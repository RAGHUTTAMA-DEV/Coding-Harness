import * as fs from "fs";
import * as path from "path";
import { PathPolicy } from "../../guardrails/pathPolicy";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".sessions",
  ".harness",
  ".eval_results",
  "Downloads"
]);

const SENSITIVE_FILE_PATTERNS: RegExp[] = [
  /^\.env($|\..+)/i,
  /\.(pem|key|pfx|p12|pkcs12)$/i,
  /^credentials\.json$/i
];

const MAX_WALK_FILES = 2500;
const MAX_MENTION_LINES = 150;
const MAX_MENTION_BYTES = 24 * 1024;

export interface MentionMatch {
  raw: string;
  filePath: string;
  startLine?: number;
  endLine?: number;
}

export interface MentionResolution {
  prompt: string;
  attachedFiles: string[];
  errors: string[];
}

export class WorkspaceService {
  private pathPolicy = new PathPolicy();

  constructor(private readonly workspaceDir: string) {}

  public isIgnoredName(name: string): boolean {
    if (IGNORED_DIRS.has(name)) return true;
    return SENSITIVE_FILE_PATTERNS.some((p) => p.test(name));
  }

  public searchDirectories(partialInput: string, limit: number = 10): string[] {
    const cleaned = partialInput.trim().replace(/^["']/, "").replace(/\\/g, "/");
    const lastSlash = cleaned.lastIndexOf("/");
    const baseSub = lastSlash >= 0 ? cleaned.slice(0, lastSlash + 1) : "";
    const prefix = lastSlash >= 0 ? cleaned.slice(lastSlash + 1).toLowerCase() : cleaned.toLowerCase();

    const targetDir = baseSub
      ? path.resolve(this.workspaceDir, baseSub)
      : this.workspaceDir;

    const results: string[] = [];
    if (!prefix || "..".startsWith(prefix)) {
      results.push(`${baseSub}..`);
    }

    try {
      const entries = fs.readdirSync(targetDir, { withFileTypes: true });
      const dirs = entries
        .filter((e) => e.isDirectory() && !IGNORED_DIRS.has(e.name))
        .map((e) => e.name)
        .filter((name) => !prefix || name.toLowerCase().includes(prefix))
        .sort((a, b) => a.localeCompare(b));

      for (const d of dirs) {
        results.push(`${baseSub}${d}/`);
        if (results.length >= limit) break;
      }
    } catch {
      // Directory may not exist yet while typing
    }

    return results.slice(0, limit);
  }

  public listDirectoryPreview(dirPath: string = this.workspaceDir, limit: number = 25): string {
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      const dirs = entries
        .filter((e) => e.isDirectory() && e.name !== ".git" && e.name !== "node_modules")
        .map((e) => `${e.name}/`)
        .sort((a, b) => a.localeCompare(b));
      const files = entries
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
      const combined = [...dirs, ...files];
      if (combined.length === 0) return "(empty directory)";
      const shown = combined.slice(0, limit);
      const more = combined.length > limit ? `\n... and ${combined.length - limit} more` : "";
      return shown.join("  ") + more;
    } catch (err: any) {
      return `(unable to list directory: ${err?.message || String(err)})`;
    }
  }

  public searchFiles(query: string, limit: number = 15): string[] {
    const q = query.trim().toLowerCase().replace(/\\/g, "/");
    const collected: string[] = [];
    let visited = 0;

    const walk = (dir: string, relBase: string) => {
      if (visited >= MAX_WALK_FILES) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (visited >= MAX_WALK_FILES) return;
        if (this.isIgnoredName(entry.name)) continue;

        const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(path.join(dir, entry.name), relPath);
        } else if (entry.isFile()) {
          visited++;
          const normalized = relPath.toLowerCase();
          if (!q || normalized.includes(q)) {
            collected.push(relPath);
          }
        }
      }
    };

    walk(this.workspaceDir, "");

    collected.sort((a, b) => {
      const aBase = path.basename(a).toLowerCase();
      const bBase = path.basename(b).toLowerCase();
      const aStarts = q ? aBase.startsWith(q) : false;
      const bStarts = q ? bBase.startsWith(q) : false;
      if (aStarts !== bStarts) return aStarts ? -1 : 1;
      return a.localeCompare(b);
    });

    return collected.slice(0, limit);
  }

  public extractMentions(input: string): MentionMatch[] {
    const regex = /(?:^|\s)@([a-zA-Z0-9_.\-/\\]+)(?:#(\d+)(?:-(\d+))?)?(?=\s|$|[,;:!?])/g;
    const matches: MentionMatch[] = [];
    let m: RegExpExecArray | null;
    while ((m = regex.exec(input)) !== null) {
      matches.push({
        raw: m[0].trim(),
        filePath: m[1].replace(/\\/g, "/"),
        startLine: m[2] ? parseInt(m[2], 10) : undefined,
        endLine: m[3] ? parseInt(m[3], 10) : undefined
      });
    }
    return matches;
  }

  public async resolveMentions(input: string): Promise<MentionResolution> {
    const mentions = this.extractMentions(input);
    if (mentions.length === 0) {
      return { prompt: input, attachedFiles: [], errors: [] };
    }

    const blocks: string[] = [];
    const attachedFiles: string[] = [];
    const errors: string[] = [];
    const seen = new Set<string>();

    for (const mention of mentions) {
      const key = `${mention.filePath}#${mention.startLine ?? ""}-${mention.endLine ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const baseName = path.basename(mention.filePath);
      if (
        SENSITIVE_FILE_PATTERNS.some((p) => p.test(baseName) || p.test(mention.filePath))
      ) {
        errors.push(`Blocked @${mention.filePath}: sensitive file cannot be attached.`);
        continue;
      }

      const policyRes = await this.pathPolicy.evaluate(
        "read_file",
        { path: mention.filePath },
        { workspaceDir: this.workspaceDir }
      );
      if (policyRes.decision === "DENY") {
        errors.push(`Blocked @${mention.filePath}: ${policyRes.reason}`);
        continue;
      }

      const fullPath = path.resolve(this.workspaceDir, mention.filePath);
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        errors.push(`File not found: @${mention.filePath}`);
        continue;
      }

      try {
        const stats = fs.statSync(fullPath);
        if (stats.size > MAX_MENTION_BYTES && !mention.startLine) {
          const fd = fs.openSync(fullPath, "r");
          const buf = Buffer.alloc(MAX_MENTION_BYTES);
          const bytesRead = fs.readSync(fd, buf, 0, MAX_MENTION_BYTES, 0);
          fs.closeSync(fd);
          const preview = buf.slice(0, bytesRead).toString("utf-8");
          blocks.push(
            `<attached_file path="${mention.filePath}" truncated="true">\n${preview}\n</attached_file>`
          );
          attachedFiles.push(mention.filePath);
          continue;
        }

        const content = fs.readFileSync(fullPath, "utf-8");
        const lines = content.split(/\r?\n/);
        const start = mention.startLine ? Math.max(1, mention.startLine) : 1;
        const end = mention.endLine
          ? Math.min(lines.length, mention.endLine)
          : Math.min(lines.length, start + MAX_MENTION_LINES - 1);

        const slice = lines.slice(start - 1, end).join("\n");
        const rangeAttr =
          mention.startLine !== undefined ? ` lines="${start}-${end}"` : "";
        blocks.push(
          `<attached_file path="${mention.filePath}"${rangeAttr}>\n${slice}\n</attached_file>`
        );
        attachedFiles.push(mention.filePath);
      } catch (err: any) {
        errors.push(`Failed to read @${mention.filePath}: ${err?.message || String(err)}`);
      }
    }

    if (blocks.length === 0) {
      return { prompt: input, attachedFiles, errors };
    }

    return {
      prompt: `${input}\n\n${blocks.join("\n\n")}`,
      attachedFiles,
      errors
    };
  }
}
