import * as path from "path";
import { Tool, ToolExecutionContext } from "./types";
import { RepoIndex, SymbolKind } from "../repo/repoIndex";
import { buildRepoMap } from "../repo/repoMap";
import {
  findSymbolDefinitions,
  findSymbolReferences,
  getFileOutline,
  searchWorkspaceSymbols
} from "../repo/symbols";
import { DiagnosticsEngine } from "../repo/diagnostics";
import { selectAffectedTests } from "../repo/testSelector";

const repoIndexCache = new Map<string, RepoIndex>();
const diagnosticsEngine = new DiagnosticsEngine();

export function getRepoIndexForWorkspace(cwd: string): RepoIndex {
  const resolved = path.resolve(cwd);
  let idx = repoIndexCache.get(resolved);
  if (!idx) {
    idx = new RepoIndex(resolved);
    repoIndexCache.set(resolved, idx);
  }
  return idx;
}

export const repoMapTool: Tool = {
  name: "repo_map",
  description:
    "Generate a cached architectural map of the repository: languages, package managers, entry points, scripts, directory layout, and key modules ranked by dependency fan-in.",
  input_schema: {
    type: "object",
    properties: {
      maxModules: {
        type: "integer",
        description: "Maximum number of key modules to list (default 15)."
      }
    }
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(args: { maxModules?: number }, context?: ToolExecutionContext): string {
    const cwd = context?.cwd || process.cwd();
    const index = getRepoIndexForWorkspace(cwd);
    const summary = buildRepoMap(cwd, index, args?.maxModules ?? 15);
    return JSON.stringify(summary, null, 2);
  }
};

export const symbolOutlineTool: Tool = {
  name: "symbol_outline",
  description:
    "List functions, classes, methods, interfaces, types, structs, enums, and exported symbols in a source file with line numbers.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Relative or absolute path to the source file."
      }
    },
    required: ["path"]
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(args: { path: string }, context?: ToolExecutionContext): string {
    const cwd = context?.cwd || process.cwd();
    const index = getRepoIndexForWorkspace(cwd);
    const outline = getFileOutline(index, cwd, args.path);
    if (!outline) {
      return `Error: File '${args.path}' not found or could not be indexed.`;
    }
    return JSON.stringify(outline, null, 2);
  }
};

export const symbolSearchTool: Tool = {
  name: "symbol_search",
  description:
    "Search indexed symbols across the workspace by name, optional kind, or language.",
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Symbol name or substring to search for."
      },
      kind: {
        type: "string",
        description: "Optional symbol kind filter (function, class, method, interface, type, enum, struct, trait, variable)."
      },
      language: {
        type: "string",
        description: "Optional language filter (typescript, javascript, python, go, rust, etc.)."
      },
      exportedOnly: {
        type: "boolean",
        description: "If true, return only exported/public symbols."
      },
      limit: {
        type: "integer",
        description: "Maximum results to return (default 50)."
      }
    },
    required: ["query"]
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(
    args: { query: string; kind?: SymbolKind; language?: string; exportedOnly?: boolean; limit?: number },
    context?: ToolExecutionContext
  ): string {
    const cwd = context?.cwd || process.cwd();
    const index = getRepoIndexForWorkspace(cwd);
    const matches = searchWorkspaceSymbols(index, args.query, {
      kind: args.kind,
      language: args.language,
      exportedOnly: args.exportedOnly,
      limit: args.limit
    });
    return JSON.stringify({ query: args.query, count: matches.length, matches }, null, 2);
  }
};

export const findDefinitionTool: Tool = {
  name: "find_definition",
  description:
    "Locate definition(s) of a symbol across the workspace, prioritizing the current file and imported modules.",
  input_schema: {
    type: "object",
    properties: {
      symbol: {
        type: "string",
        description: "Exact symbol name to locate."
      },
      fromFile: {
        type: "string",
        description: "Optional file path where the symbol is referenced, used to rank imported definitions first."
      }
    },
    required: ["symbol"]
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(args: { symbol: string; fromFile?: string }, context?: ToolExecutionContext): string {
    const cwd = context?.cwd || process.cwd();
    const index = getRepoIndexForWorkspace(cwd);
    const definitions = findSymbolDefinitions(index, cwd, args.symbol, args.fromFile);
    return JSON.stringify({ symbol: args.symbol, count: definitions.length, definitions }, null, 2);
  }
};

export const findReferencesTool: Tool = {
  name: "find_references",
  description:
    "Find references to a symbol across indexed workspace source files.",
  input_schema: {
    type: "object",
    properties: {
      symbol: {
        type: "string",
        description: "Exact symbol name to find references for."
      },
      pathPrefix: {
        type: "string",
        description: "Optional directory/path prefix to scope the search."
      },
      limit: {
        type: "integer",
        description: "Maximum references to return (default 100)."
      }
    },
    required: ["symbol"]
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(
    args: { symbol: string; pathPrefix?: string; limit?: number },
    context?: ToolExecutionContext
  ): string {
    const cwd = context?.cwd || process.cwd();
    const index = getRepoIndexForWorkspace(cwd);
    const references = findSymbolReferences(index, cwd, args.symbol, {
      pathPrefix: args.pathPrefix,
      limit: args.limit
    });
    return JSON.stringify({ symbol: args.symbol, count: references.length, references }, null, 2);
  }
};

export const diagnosticsTool: Tool = {
  name: "diagnostics",
  description:
    "Run language-agnostic compiler, typecheck, or syntax diagnostics for the workspace or a specific file. Auto-discovers available language tooling (TS/JS, Python, Go, Rust, etc.) or runs an explicit custom command.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Optional file path to check/filter diagnostics for."
      },
      command: {
        type: "string",
        description: "Optional custom diagnostic/linter command to run (for any language or toolchain)."
      }
    }
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  async run(
    args: { path?: string; command?: string },
    context?: ToolExecutionContext
  ): Promise<string> {
    const cwd = context?.cwd || process.cwd();
    const result = await diagnosticsEngine.run({
      workspaceDir: cwd,
      targetPath: args?.path,
      customCommand: args?.command,
      backend: context?.executionBackend,
      signal: context?.abortSignal
    });
    return JSON.stringify(result, null, 2);
  }
};

export const selectTestsTool: Tool = {
  name: "select_tests",
  description:
    "Select test files likely affected by changed source files using the dependency graph and naming conventions. Always reports whether full-suite fallback is required.",
  input_schema: {
    type: "object",
    properties: {
      changedFiles: {
        type: "array",
        items: { type: "string" },
        description: "Changed file paths (defaults to files changed in the current agent run if omitted)."
      }
    }
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(args: { changedFiles?: string[] }, context?: ToolExecutionContext): string {
    const cwd = context?.cwd || process.cwd();
    const index = getRepoIndexForWorkspace(cwd);
    const files =
      args?.changedFiles && args.changedFiles.length > 0
        ? args.changedFiles
        : context?.changedFiles
        ? Array.from(context.changedFiles)
        : [];
    const selection = selectAffectedTests(cwd, index, files);
    return JSON.stringify(selection, null, 2);
  }
};
