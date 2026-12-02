import * as fs from "fs/promises";
import * as path from "path";
import { Tool, ToolExecutionContext } from "./types";
import {
  atomicWriteFile,
  computeContentHash,
  recordFileRead,
  verifyFileEditable
} from "./fileState";

export const writeTool: Tool = {
  name: "write_file",
  description:
    "Write content to a file at a specific path. If the file already exists, it must have been read first in the current run and will be overwritten atomically. Parent directories are created if they do not exist.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The absolute or relative path to the file to write."
      },
      content: {
        type: "string",
        description: "The complete content to write into the file."
      },
      reason: {
        type: "string",
        description: "Optional brief explanation for why this file is being created or overwritten."
      }
    },
    required: ["path", "content"]
  },
  isMutating: true,
  metadata: { effect: "write", concurrency: "serial", idempotent: true },
  async run(
    args: { path: string; content: string; reason?: string },
    context?: ToolExecutionContext
  ): Promise<string> {
    try {
      const baseDir = context?.cwd || process.cwd();
      const targetPath = path.resolve(baseDir, args.path);

      const editCheck = await verifyFileEditable(context, targetPath, args.path);
      if (!editCheck.ok) {
        return editCheck.error;
      }

      const parentDir = path.dirname(targetPath);
      await fs.mkdir(parentDir, { recursive: true });

      await atomicWriteFile(targetPath, args.content);
      const stats = await fs.stat(targetPath);
      recordFileRead(context, targetPath, stats, computeContentHash(args.content));

      const lines = args.content.split(/\r?\n/).length;
      return `Success: Wrote file successfully to '${args.path}' (${lines} lines, ${args.content.length} characters).`;
    } catch (error: any) {
      return `Error writing file: ${error.message}`;
    }
  }
};
