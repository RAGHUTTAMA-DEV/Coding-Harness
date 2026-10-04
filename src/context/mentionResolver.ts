import * as fs from "fs";
import * as path from "path";
import { SkillManager } from "../skills";

export interface ResolvedMention {
  type: "file" | "dir" | "skill";
  raw: string;
  name: string;
  summary: string;
  content: string;
}

export interface ResolvedContext {
  originalPrompt: string;
  augmentedPrompt: string;
  mentions: ResolvedMention[];
  hasMentions: boolean;
}

export class MentionResolver {
  private workspaceDir: string;
  private skillManager: SkillManager;
  private cachedFiles: string[] = [];
  private cachedDirs: string[] = [];
  private lastIndexTime: number = 0;
  private readonly indexTtlMs: number = 4000;

  private readonly ignoredDirs = new Set([
    "node_modules",
    ".git",
    "dist",
    ".sessions",
    "coverage",
    ".harness",
    ".tmp"
  ]);

  constructor(workspaceDir: string = process.cwd(), skillManager?: SkillManager) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.skillManager = skillManager || new SkillManager(this.workspaceDir);
  }

  /**
   * Refreshes the cached list of workspace files and directories
   */
  private refreshIndex(): void {
    const now = Date.now();
    if (now - this.lastIndexTime < this.indexTtlMs && this.cachedFiles.length > 0) {
      return;
    }

    this.lastIndexTime = now;
    const files: string[] = [];
    const dirs: string[] = [];

    const walk = (currentDir: string, depth: number) => {
      if (depth > 6) return;

      try {
        const entries = fs.readdirSync(currentDir, { withFileTypes: true });
        for (const entry of entries) {
          if (this.ignoredDirs.has(entry.name)) continue;

          const fullPath = path.join(currentDir, entry.name);
          const relPath = path.relative(this.workspaceDir, fullPath).replace(/\\/g, "/");

          if (entry.isDirectory()) {
            dirs.push(relPath);
            walk(fullPath, depth + 1);
          } else if (entry.isFile()) {
            files.push(relPath);
          }
        }
      } catch {}
    };

    walk(this.workspaceDir, 0);
    this.cachedFiles = files;
    this.cachedDirs = dirs;
  }

  /**
   * Generate autocomplete recommendations for a given line of text
   */
  public getCompletions(line: string): { completions: string[]; prefix: string } {
    this.refreshIndex();

    // Look for the active mention token at the end of the line
    const match = line.match(/(?:^|\s)(@(?:[a-zA-Z0-9_\-\.\/:]*))$/);
    if (!match) {
      return { completions: [], prefix: "" };
    }

    const token = match[1]; // e.g. "@", "@src/", "@file", "@dir", "@skill"
    const query = token.slice(1).toLowerCase(); // remove leading '@'

    // 1. Explicit syntax: @file <path> or @file:path
    if (token.startsWith("@file:") || token.startsWith("@file/")) {
      const subQuery = token.slice(6).toLowerCase();
      const matches = this.cachedFiles
        .filter((f) => f.toLowerCase().includes(subQuery))
        .slice(0, 15)
        .map((f) => `@file:${f}`);
      return { completions: matches, prefix: token };
    }

    // 2. Explicit syntax: @dir <path> or @dir:path
    if (token.startsWith("@dir:") || token.startsWith("@dir/")) {
      const subQuery = token.slice(5).toLowerCase();
      const matches = this.cachedDirs
        .filter((d) => d.toLowerCase().includes(subQuery))
        .slice(0, 15)
        .map((d) => `@dir:${d}`);
      return { completions: matches, prefix: token };
    }

    // 3. Explicit syntax: @skill <name> or @skill:name
    if (token.startsWith("@skill:") || token.startsWith("@skill/")) {
      const subQuery = token.slice(7).toLowerCase();
      const skills = this.skillManager.listSkills();
      const matches = skills
        .filter((s) => s.name.toLowerCase().includes(subQuery))
        .map((s) => `@skill:${s.name}`);
      return { completions: matches, prefix: token };
    }

    // 4. Default query matching:
    const results: string[] = [];

    // Base keywords
    const keywords = ["@file", "@dir", "@skill"];
    for (const kw of keywords) {
      if (kw.startsWith(token.toLowerCase())) {
        results.push(kw);
      }
    }

    // Matching files
    const matchingFiles = this.cachedFiles
      .filter((f) => f.toLowerCase().includes(query))
      .slice(0, 10)
      .map((f) => `@${f}`);
    results.push(...matchingFiles);

    // Matching directories
    const matchingDirs = this.cachedDirs
      .filter((d) => d.toLowerCase().includes(query))
      .slice(0, 5)
      .map((d) => `@dir:${d}`);
    results.push(...matchingDirs);

    // Matching skills
    const matchingSkills = this.skillManager
      .listSkills()
      .filter((s) => s.name.toLowerCase().includes(query))
      .slice(0, 5)
      .map((s) => `@skill:${s.name}`);
    results.push(...matchingSkills);

    return { completions: results, prefix: token };
  }

  /**
   * Resolves file contents and metadata
   */
  private resolveFile(relOrAbsPath: string): ResolvedMention | null {
    const candidatePaths = [
      path.resolve(this.workspaceDir, relOrAbsPath),
      path.resolve(relOrAbsPath)
    ];

    const targetPath = candidatePaths.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!targetPath) return null;

    try {
      const stats = fs.statSync(targetPath);
      const ext = path.extname(targetPath).slice(1) || "txt";
      const displayPath = path.relative(this.workspaceDir, targetPath).replace(/\\/g, "/");

      let content = fs.readFileSync(targetPath, "utf-8");
      const totalLines = content.split(/\r?\n/).length;

      // Truncate if file is overly massive (> 1000 lines or > 60KB)
      if (totalLines > 1000 || stats.size > 60000) {
        const lines = content.split(/\r?\n/).slice(0, 500);
        content = `${lines.join("\n")}\n\n... [Truncated remaining ${
          totalLines - 500
        } lines due to length limit]`;
      }

      return {
        type: "file",
        raw: `@${displayPath}`,
        name: displayPath,
        summary: `${totalLines} lines (${Math.round(stats.size / 1024)} KB)`,
        content: `### File Context: \`${displayPath}\` (${totalLines} lines)\n\`\`\`${ext}\n${content}\n\`\`\``
      };
    } catch {
      return null;
    }
  }

  /**
   * Resolves directory structure
   */
  private resolveDirectory(relOrAbsPath: string): ResolvedMention | null {
    const candidatePaths = [
      path.resolve(this.workspaceDir, relOrAbsPath),
      path.resolve(relOrAbsPath)
    ];

    const targetPath = candidatePaths.find((p) => fs.existsSync(p) && fs.statSync(p).isDirectory());
    if (!targetPath) return null;

    try {
      const displayPath = path.relative(this.workspaceDir, targetPath).replace(/\\/g, "/") || ".";
      const treeLines: string[] = [];

      const walkTree = (dir: string, prefix: string, depth: number) => {
        if (depth > 3) return;
        const entries = fs.readdirSync(dir, { withFileTypes: true });

        const filtered = entries.filter((e) => !this.ignoredDirs.has(e.name));
        for (let i = 0; i < filtered.length; i++) {
          const entry = filtered[i];
          const isLast = i === filtered.length - 1;
          const marker = isLast ? "└── " : "├── ";
          const childPrefix = isLast ? "    " : "│   ";

          if (entry.isDirectory()) {
            treeLines.push(`${prefix}${marker}${entry.name}/`);
            walkTree(path.join(dir, entry.name), `${prefix}${childPrefix}`, depth + 1);
          } else {
            treeLines.push(`${prefix}${marker}${entry.name}`);
          }
        }
      };

      treeLines.push(`${displayPath}/`);
      walkTree(targetPath, "", 0);

      const tree = treeLines.join("\n");
      const count = treeLines.length - 1;

      return {
        type: "dir",
        raw: `@dir:${displayPath}`,
        name: displayPath,
        summary: `${count} items`,
        content: `### Directory Structure: \`${displayPath}\`\n\`\`\`text\n${tree}\n\`\`\``
      };
    } catch {
      return null;
    }
  }

  /**
   * Resolves skill instructions
   */
  private resolveSkill(skillName: string): ResolvedMention | null {
    const skill = this.skillManager.getSkill(skillName);
    if (!skill) return null;

    return {
      type: "skill",
      raw: `@skill:${skill.name}`,
      name: skill.name,
      summary: skill.description,
      content: `### Applied Skill: \`${skill.name}\`\n${skill.instructions}`
    };
  }

  /**
   * Parses user prompt, resolves all mentioned files/dirs/skills,
   * and produces augmented context for the LLM.
   */
  public resolve(prompt: string): ResolvedContext {
    this.refreshIndex();
    const mentions: ResolvedMention[] = [];
    const seenNames = new Set<string>();

    // 1. Match explicit @file:<path> or @file <path>
    const fileRegex = /@file(?::|\s+)([^\s"']+)/g;
    let fileMatch;
    while ((fileMatch = fileRegex.exec(prompt)) !== null) {
      const filePath = fileMatch[1].trim();
      const resolved = this.resolveFile(filePath);
      if (resolved && !seenNames.has(resolved.name)) {
        seenNames.add(resolved.name);
        mentions.push(resolved);
      }
    }

    // 2. Match explicit @dir:<path> or @dir <path>
    const dirRegex = /@dir(?::|\s+)([^\s"']+)/g;
    let dirMatch;
    while ((dirMatch = dirRegex.exec(prompt)) !== null) {
      const dirPath = dirMatch[1].trim();
      const resolved = this.resolveDirectory(dirPath);
      if (resolved && !seenNames.has(resolved.name)) {
        seenNames.add(resolved.name);
        mentions.push(resolved);
      }
    }

    // 3. Match explicit @skill:<name> or @skill <name>
    const skillRegex = /@skill(?::|\s+)([a-zA-Z0-9_\-]+)/g;
    let skillMatch;
    while ((skillMatch = skillRegex.exec(prompt)) !== null) {
      const skillName = skillMatch[1].trim();
      const resolved = this.resolveSkill(skillName);
      if (resolved && !seenNames.has(resolved.name)) {
        seenNames.add(resolved.name);
        mentions.push(resolved);
      }
    }

    // 4. Match direct path mentions: @path/to/file or @filename.ext
    const genericMentionRegex = /@([a-zA-Z0-9_\-\.\/]+)/g;
    let genericMatch;
    while ((genericMatch = genericMentionRegex.exec(prompt)) !== null) {
      const candidate = genericMatch[1].trim();
      if (candidate === "file" || candidate === "dir" || candidate === "skill") {
        continue;
      }

      // Check if it matches a file
      const resolvedFile = this.resolveFile(candidate);
      if (resolvedFile && !seenNames.has(resolvedFile.name)) {
        seenNames.add(resolvedFile.name);
        mentions.push(resolvedFile);
        continue;
      }

      // Check if it matches a directory
      const resolvedDir = this.resolveDirectory(candidate);
      if (resolvedDir && !seenNames.has(resolvedDir.name)) {
        seenNames.add(resolvedDir.name);
        mentions.push(resolvedDir);
        continue;
      }

      // Check if it matches a skill
      const resolvedSkill = this.resolveSkill(candidate);
      if (resolvedSkill && !seenNames.has(resolvedSkill.name)) {
        seenNames.add(resolvedSkill.name);
        mentions.push(resolvedSkill);
      }
    }

    if (mentions.length === 0) {
      return {
        originalPrompt: prompt,
        augmentedPrompt: prompt,
        mentions: [],
        hasMentions: false
      };
    }

    const contextSection = mentions.map((m) => m.content).join("\n\n");
    const augmentedPrompt = `${prompt}\n\n---\n### ATTACHED CONTEXT MENTIONS:\n${contextSection}`;

    return {
      originalPrompt: prompt,
      augmentedPrompt,
      mentions,
      hasMentions: true
    };
  }
}
