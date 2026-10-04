import * as fs from "fs";
import * as path from "path";
import { Skill } from "./types";
import { BUILTIN_SKILLS } from "./builtinSkills";

export class SkillManager {
  private workspaceDir: string;
  private skillsDir: string;
  private activeSkillNames: Set<string> = new Set();
  private cachedCustomSkills: Map<string, Skill> = new Map();
  private lastScanTime: number = 0;
  private readonly scanCacheTtlMs: number = 2000;

  constructor(workspaceDir: string = process.cwd()) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.skillsDir = path.join(this.workspaceDir, ".harness", "skills");
    if (!fs.existsSync(this.skillsDir)) {
      try {
        fs.mkdirSync(this.skillsDir, { recursive: true });
      } catch {}
    }
  }

  public getWorkspaceDir(): string {
    return this.workspaceDir;
  }

  public getSkillsDir(): string {
    return this.skillsDir;
  }

  /**
   * Parse a SKILL.md file with optional YAML frontmatter
   */
  private parseSkillFile(filePath: string, defaultName: string): Skill | null {
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      let name = defaultName;
      let description = "Custom workspace skill";
      let instructions = content;

      if (content.startsWith("---")) {
        const endFrontmatter = content.indexOf("---", 3);
        if (endFrontmatter !== -1) {
          const frontmatter = content.slice(3, endFrontmatter);
          instructions = content.slice(endFrontmatter + 3).trim();

          for (const line of frontmatter.split(/\r?\n/)) {
            const separator = line.indexOf(":");
            if (separator !== -1) {
              const key = line.slice(0, separator).trim().toLowerCase();
              const value = line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
              if (key === "name" && value) name = value;
              if (key === "description" && value) description = value;
            }
          }
        }
      }

      return {
        name,
        description,
        instructions,
        path: filePath,
        isBuiltin: false
      };
    } catch {
      return null;
    }
  }

  /**
   * Rescan custom skills from workspace directories
   */
  private scanCustomSkills(): void {
    const now = Date.now();
    if (now - this.lastScanTime < this.scanCacheTtlMs) {
      return;
    }
    this.lastScanTime = now;
    this.cachedCustomSkills.clear();

    const candidateDirs = [
      path.join(this.workspaceDir, ".harness", "skills"),
      path.join(this.workspaceDir, "skills")
    ];

    for (const baseDir of candidateDirs) {
      if (!fs.existsSync(baseDir)) continue;

      try {
        const entries = fs.readdirSync(baseDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const skillFilePath = path.join(baseDir, entry.name, "SKILL.md");
            if (fs.existsSync(skillFilePath)) {
              const skill = this.parseSkillFile(skillFilePath, entry.name);
              if (skill) {
                this.cachedCustomSkills.set(skill.name.toLowerCase(), skill);
              }
            }
          } else if (entry.isFile() && entry.name.endsWith(".md")) {
            const skillName = path.basename(entry.name, ".md");
            const skill = this.parseSkillFile(path.join(baseDir, entry.name), skillName);
            if (skill) {
              this.cachedCustomSkills.set(skill.name.toLowerCase(), skill);
            }
          }
        }
      } catch {}
    }
  }

  /**
   * List all available skills (built-in + workspace custom)
   */
  public listSkills(): Skill[] {
    this.scanCustomSkills();
    const result: Skill[] = [...BUILTIN_SKILLS];

    for (const [_, skill] of this.cachedCustomSkills) {
      // Overwrite or append custom skills
      const existingIdx = result.findIndex(
        (s) => s.name.toLowerCase() === skill.name.toLowerCase()
      );
      if (existingIdx !== -1) {
        result[existingIdx] = skill;
      } else {
        result.push(skill);
      }
    }

    return result;
  }

  /**
   * Get a skill by name
   */
  public getSkill(name: string): Skill | null {
    const lower = name.trim().toLowerCase();
    this.scanCustomSkills();

    if (this.cachedCustomSkills.has(lower)) {
      return this.cachedCustomSkills.get(lower)!;
    }

    const builtin = BUILTIN_SKILLS.find((s) => s.name.toLowerCase() === lower);
    return builtin || null;
  }

  /**
   * Create or update a custom workspace skill
   */
  public createSkill(
    name: string,
    description: string,
    instructions: string
  ): Skill {
    const safeName = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-");
    const skillDir = path.join(this.skillsDir, safeName);

    if (!fs.existsSync(skillDir)) {
      fs.mkdirSync(skillDir, { recursive: true });
    }

    const skillPath = path.join(skillDir, "SKILL.md");
    const content = `---
name: ${safeName}
description: ${description}
---

${instructions.trim()}
`;

    fs.writeFileSync(skillPath, content, "utf-8");
    this.lastScanTime = 0; // Invalidate cache

    return {
      name: safeName,
      description,
      instructions,
      path: skillPath,
      isBuiltin: false
    };
  }

  /**
   * Delete a custom workspace skill
   */
  public deleteSkill(name: string): boolean {
    const lower = name.trim().toLowerCase();
    const skillDir = path.join(this.skillsDir, lower);

    if (fs.existsSync(skillDir)) {
      try {
        fs.rmSync(skillDir, { recursive: true, force: true });
        this.activeSkillNames.delete(lower);
        this.lastScanTime = 0;
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * Activate a skill by name
   */
  public activateSkill(name: string): boolean {
    const skill = this.getSkill(name);
    if (!skill) return false;
    this.activeSkillNames.add(skill.name.toLowerCase());
    return true;
  }

  /**
   * Deactivate a skill by name
   */
  public deactivateSkill(name: string): boolean {
    const lower = name.trim().toLowerCase();
    if (this.activeSkillNames.has(lower)) {
      this.activeSkillNames.delete(lower);
      return true;
    }
    return false;
  }

  /**
   * Get all currently active skills
   */
  public getActiveSkills(): Skill[] {
    const active: Skill[] = [];
    for (const name of this.activeSkillNames) {
      const skill = this.getSkill(name);
      if (skill) active.push(skill);
    }
    return active;
  }

  /**
   * Check if a specific skill is active
   */
  public isSkillActive(name: string): boolean {
    return this.activeSkillNames.has(name.trim().toLowerCase());
  }

  /**
   * Formats active skills into a prompt injection block for the LLM
   */
  public formatActiveSkillsPrompt(): string {
    const active = this.getActiveSkills();
    if (active.length === 0) return "";

    const sections = active.map((skill) => {
      return `[ACTIVE SKILL: ${skill.name}]\n${skill.instructions}`;
    });

    return `\n\n### ACTIVE HARNESS SKILLS\nThe following specialized skills are currently activated for this session:\n\n${sections.join(
      "\n\n"
    )}`;
  }
}
