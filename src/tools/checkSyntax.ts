import * as fs from "fs/promises";
import * as path from "path";
import { Tool, ToolExecutionContext } from "./types";

type LoaderType = "js" | "jsx" | "ts" | "tsx";

function getLoaderForExtension(ext: string): LoaderType | "json" | null {
  switch (ext.toLowerCase()) {
    case ".js":
    case ".mjs":
    case ".cjs":
      return "js";
    case ".jsx":
      return "jsx";
    case ".ts":
    case ".mts":
    case ".cts":
      return "ts";
    case ".tsx":
      return "tsx";
    case ".json":
      return "json";
    default:
      return null;
  }
}

export const checkSyntaxTool: Tool = {
  name: "check_syntax",
  description:
    "Check a source file for syntax errors using an in-process parser (JS/TS/JSX/TSX/JSON). Note: this validates syntax only; use typecheck/build commands for full project type checking.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The absolute or relative path to the file to check."
      }
    },
    required: ["path"]
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  async run(args: { path: string }, context?: ToolExecutionContext): Promise<string> {
    try {
      const baseDir = context?.cwd || process.cwd();
      const targetPath = path.resolve(baseDir, args.path);

      try {
        const stats = await fs.stat(targetPath);
        if (!stats.isFile()) {
          return `Error: Path '${args.path}' is not a file.`;
        }
      } catch {
        return `Error: File not found at '${args.path}'.`;
      }

      const ext = path.extname(targetPath);
      const loader = getLoaderForExtension(ext);
      if (!loader) {
        return `Unsupported syntax check: no syntax validator is configured for '${ext || "unknown"}' files (${args.path}). Use a language-specific linter or compiler via run_command.`;
      }

      const content = await fs.readFile(targetPath, "utf-8");

      if (loader === "json") {
        try {
          JSON.parse(content);
          return `Success: No syntax errors found in '${args.path}'.`;
        } catch (err: any) {
          return `Syntax/Compilation Errors found in '${args.path}':\n${err.message}`;
        }
      }

      try {
        const transpiler = new Bun.Transpiler({ loader });
        transpiler.transformSync(content);
        return `Success: No syntax or compilation errors found in '${args.path}'.`;
      } catch (err: any) {
        const lineInfo =
          err?.position?.line !== undefined
            ? ` (line ${err.position.line}${err.position.column !== undefined ? `:${err.position.column}` : ""})`
            : "";
        return `Syntax/Compilation Errors found in '${args.path}'${lineInfo}:\n${err?.message || String(err)}`;
      }
    } catch (error: any) {
      return `Error checking syntax: ${error.message}`;
    }
  }
};
