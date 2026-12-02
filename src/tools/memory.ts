import { Tool, ToolExecutionContext } from "./types";
import { MemoryCategory, ProjectMemory } from "../memory/projectMemory";

export const memoryReadTool: Tool = {
  name: "memory_read",
  description:
    "Read verified project engineering memory facts (architecture, commands, conventions, modules, pitfalls), optionally revalidating against current workspace files.",
  input_schema: {
    type: "object",
    properties: {
      category: {
        type: "string",
        enum: ["architecture", "commands", "conventions", "modules", "pitfalls"],
        description: "Optional category filter."
      },
      revalidate: {
        type: "boolean",
        description: "If true, checks referencedFiles against disk and flags stale entries."
      }
    }
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(
    args: { category?: MemoryCategory; revalidate?: boolean },
    context?: ToolExecutionContext
  ): string {
    const memory = new ProjectMemory(context?.cwd || process.cwd());
    const revalidation = args?.revalidate ? memory.revalidate() : undefined;
    const facts = memory.list({ category: args?.category });
    return JSON.stringify({ revalidation, count: facts.length, facts }, null, 2);
  }
};

export const memoryWriteTool: Tool = {
  name: "memory_write",
  description:
    "Store or update a concise, verified project-scoped engineering fact in .harness/memory.json. Never store secrets.",
  input_schema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Optional existing fact ID to correct/update." },
      category: {
        type: "string",
        enum: ["architecture", "commands", "conventions", "modules", "pitfalls"]
      },
      fact: { type: "string", description: "Concise verified fact." },
      source: { type: "string", description: "Where/how this fact was verified (e.g. 'bun test', 'src/agent.ts')." },
      referencedFiles: {
        type: "array",
        items: { type: "string" },
        description: "Optional file paths this fact depends on for staleness revalidation."
      }
    },
    required: ["category", "fact", "source"]
  },
  isMutating: false,
  metadata: { effect: "write", concurrency: "serial", idempotent: true },
  run(
    args: {
      id?: string;
      category: MemoryCategory;
      fact: string;
      source: string;
      referencedFiles?: string[];
    },
    context?: ToolExecutionContext
  ): string {
    try {
      const memory = new ProjectMemory(context?.cwd || process.cwd());
      const saved = memory.upsert(args);
      return JSON.stringify({ saved }, null, 2);
    } catch (err: any) {
      return `Error saving memory: ${err.message}`;
    }
  }
};

export const memoryDeleteTool: Tool = {
  name: "memory_delete",
  description: "Delete a project memory fact by ID.",
  input_schema: {
    type: "object",
    properties: {
      id: { type: "string", description: "ID of the memory fact to delete." }
    },
    required: ["id"]
  },
  isMutating: false,
  metadata: { effect: "write", concurrency: "serial", idempotent: true },
  run(args: { id: string }, context?: ToolExecutionContext): string {
    const memory = new ProjectMemory(context?.cwd || process.cwd());
    const deleted = memory.delete(args.id);
    return JSON.stringify({ id: args.id, deleted }, null, 2);
  }
};
