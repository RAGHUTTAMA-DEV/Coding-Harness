import * as fs from "fs";
import * as path from "path";
import { SecretScanner } from "../guardrails/secretScanner";

export type MemoryCategory =
  | "architecture"
  | "commands"
  | "conventions"
  | "modules"
  | "pitfalls";

export interface MemoryFact {
  id: string;
  category: MemoryCategory;
  fact: string;
  source: string;
  referencedFiles?: string[];
  createdAt: string;
  updatedAt: string;
  stale?: boolean;
  staleReason?: string;
}

export class ProjectMemory {
  private workspaceDir: string;
  private filePath: string;
  private facts: MemoryFact[] = [];

  constructor(workspaceDir: string = process.cwd()) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.filePath = path.join(this.workspaceDir, ".harness", "memory.json");
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
        if (Array.isArray(parsed)) {
          this.facts = parsed;
        }
      }
    } catch {
      this.facts = [];
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(this.facts, null, 2), "utf-8");
    fs.renameSync(tmp, this.filePath);
  }

  public list(options?: { category?: MemoryCategory; includeStale?: boolean }): MemoryFact[] {
    return this.facts.filter((f) => {
      if (options?.category && f.category !== options.category) return false;
      if (options?.includeStale === false && f.stale) return false;
      return true;
    });
  }

  public upsert(input: {
    id?: string;
    category: MemoryCategory;
    fact: string;
    source: string;
    referencedFiles?: string[];
  }): MemoryFact {
    const trimmedFact = input.fact.trim();
    if (!trimmedFact) {
      throw new Error("Memory fact cannot be empty.");
    }

    // Reject secrets before storing
    const redacted = SecretScanner.redact(trimmedFact);
    if (redacted !== trimmedFact) {
      throw new Error("Refusing to store memory fact containing potential secrets or credentials.");
    }

    const now = new Date().toISOString();
    const id = input.id || `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const existing = this.facts.find((f) => f.id === id);

    if (existing) {
      existing.category = input.category;
      existing.fact = trimmedFact;
      existing.source = input.source;
      existing.referencedFiles = input.referencedFiles;
      existing.updatedAt = now;
      existing.stale = false;
      existing.staleReason = undefined;
      this.save();
      return existing;
    }

    const created: MemoryFact = {
      id,
      category: input.category,
      fact: trimmedFact,
      source: input.source,
      referencedFiles: input.referencedFiles,
      createdAt: now,
      updatedAt: now
    };
    this.facts.push(created);
    this.save();
    return created;
  }

  public delete(id: string): boolean {
    const idx = this.facts.findIndex((f) => f.id === id);
    if (idx === -1) return false;
    this.facts.splice(idx, 1);
    this.save();
    return true;
  }

  /**
   * Revalidates remembered facts against current workspace files.
   */
  public revalidate(): { checked: number; staleCount: number; staleIds: string[] } {
    const staleIds: string[] = [];
    for (const fact of this.facts) {
      if (!fact.referencedFiles || fact.referencedFiles.length === 0) {
        fact.stale = false;
        fact.staleReason = undefined;
        continue;
      }
      const missing = fact.referencedFiles.filter(
        (rel) => !fs.existsSync(path.resolve(this.workspaceDir, rel))
      );
      if (missing.length > 0) {
        fact.stale = true;
        fact.staleReason = `Referenced file(s) missing: ${missing.join(", ")}`;
        staleIds.push(fact.id);
      } else {
        fact.stale = false;
        fact.staleReason = undefined;
      }
    }
    this.save();
    return {
      checked: this.facts.length,
      staleCount: staleIds.length,
      staleIds
    };
  }
}
