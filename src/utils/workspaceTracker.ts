import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".harness",
  ".sessions",
  ".eval_results",
  "dist",
  "build",
  ".gemini"
]);

const MAX_HASH_BYTES = 2 * 1024 * 1024;

export interface WorkspaceDelta {
  added: string[];
  modified: string[];
  deleted: string[];
  allChanged: string[];
}

/**
 * Tracks workspace file fingerprints (SHA-256 content hashes) so mutations from
 * shell commands (sed, mv, rm, scripts) are detected just like edit_file/write_file,
 * while preserving pre-existing user changes in the initial baseline.
 */
export class WorkspaceTracker {
  private workspaceDir: string;
  private baseline: Map<string, string> = new Map();
  private lastSnapshot: Map<string, string> = new Map();

  constructor(workspaceDir: string) {
    this.workspaceDir = path.resolve(workspaceDir);
  }

  public captureBaseline(): void {
    this.baseline = this.scanWorkspace();
    this.lastSnapshot = new Map(this.baseline);
  }

  public detectChangesSinceLastCheck(): WorkspaceDelta {
    const current = this.scanWorkspace();
    const added: string[] = [];
    const modified: string[] = [];
    const deleted: string[] = [];

    for (const [relPath, hash] of current.entries()) {
      const prev = this.lastSnapshot.get(relPath);
      if (prev === undefined) {
        added.push(relPath);
      } else if (prev !== hash) {
        modified.push(relPath);
      }
    }

    for (const relPath of this.lastSnapshot.keys()) {
      if (!current.has(relPath)) {
        deleted.push(relPath);
      }
    }

    this.lastSnapshot = current;
    return {
      added,
      modified,
      deleted,
      allChanged: [...added, ...modified, ...deleted]
    };
  }

  private scanWorkspace(): Map<string, string> {
    const result = new Map<string, string>();
    if (!fs.existsSync(this.workspaceDir)) {
      return result;
    }

    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (entry.isFile()) {
          const relPath = path.relative(this.workspaceDir, fullPath).replace(/\\/g, "/");
          result.set(relPath, this.fingerprintFile(fullPath));
        }
      }
    };

    walk(this.workspaceDir);
    return result;
  }

  private fingerprintFile(filePath: string): string {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_HASH_BYTES) {
        return `stat:${stat.size}:${stat.mtimeMs}`;
      }
      const buf = fs.readFileSync(filePath);
      return crypto.createHash("sha256").update(buf).digest("hex");
    } catch {
      return "unreadable";
    }
  }
}
