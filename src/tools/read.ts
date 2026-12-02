import * as fs from "fs/promises";
import * as path from "path";
import { Tool, ToolContext } from "./types";
import { computeContentHash, recordFileRead } from "./fileState";

const MAX_UNTRUNCATED_LINES = 500;
const MAX_OUTPUT_CHARS = 32_000;
const MAX_LINE_CHARS = 2_000;
const MAX_READ_BYTES = 2 * 1024 * 1024; // 2 MB cap for full-file decode

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  if (sampleLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const byte = buf[i];
    if (byte === 0) {
      return true;
    }
    // Control characters other than tab (9), LF (10), CR (13)
    if (byte < 7 || (byte > 14 && byte < 32)) {
      suspicious++;
    }
  }
  return suspicious / sampleLen > 0.3;
}

export const readTool: Tool = {
  name: "read_file",
  description:
    "Read the contents of a text file at a specific path, optionally within a line range. Rejects binary files and enforces line, line-length, and character bounds with explicit truncation metadata.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The absolute or relative path to the file to read."
      },
      startLine: {
        type: "integer",
        description: "The starting line number to read (1-indexed, optional)."
      },
      endLine: {
        type: "integer",
        description: "The ending line number to read (1-indexed, inclusive, optional)."
      }
    },
    required: ["path"]
  },
  isMutating: false,
  async run(
    args: { path: string; startLine?: number; endLine?: number },
    context?: ToolContext
  ): Promise<string> {
    try {
      const baseDir = context?.cwd || process.cwd();
      const targetPath = path.resolve(baseDir, args.path);

      let stats;
      try {
        stats = await fs.stat(targetPath);
        if (!stats.isFile()) {
          return `Error: Path '${args.path}' is not a file.`;
        }
      } catch {
        return `Error: File not found at '${args.path}'.`;
      }

      if (stats.size === 0) {
        recordFileRead(context, targetPath, stats, computeContentHash(""));
        return `File: ${args.path}\nLines: 0 of 0 (0 bytes)\n\n[File is empty]`;
      }

      const handle = await fs.open(targetPath, "r");
      let buffer: Buffer;
      let bytesTruncated = false;
      try {
        const readSize = Math.min(stats.size, MAX_READ_BYTES);
        bytesTruncated = stats.size > MAX_READ_BYTES;
        buffer = Buffer.alloc(readSize);
        await handle.read(buffer, 0, readSize, 0);
      } finally {
        await handle.close();
      }

      if (isBinaryBuffer(buffer)) {
        return `Error: Binary file detected at '${args.path}' (${stats.size} bytes). Refusing to decode binary content as text.`;
      }

      const contentHash = bytesTruncated ? undefined : computeContentHash(buffer);
      recordFileRead(context, targetPath, stats, contentHash);

      const content = buffer.toString("utf-8");
      const lines = content.split(/\r?\n/);
      const totalLines = lines.length;

      let start = 1;
      let end = totalLines;

      if (args.startLine !== undefined) {
        start = Math.max(1, args.startLine);
      }
      if (args.endLine !== undefined) {
        end = Math.min(totalLines, Math.max(start, args.endLine));
      }

      let linesTruncated = false;
      if (args.startLine === undefined && args.endLine === undefined && totalLines > MAX_UNTRUNCATED_LINES) {
        end = MAX_UNTRUNCATED_LINES;
        linesTruncated = true;
      }

      const selectedLines = lines.slice(start - 1, end);
      let lineCharsTruncated = 0;
      const formattedLinesList: string[] = [];
      let totalOutputChars = 0;
      let charsBudgetTruncated = false;
      let actualEnd = start - 1;

      for (let i = 0; i < selectedLines.length; i++) {
        const lineNum = start + i;
        let lineText = selectedLines[i];
        if (lineText.length > MAX_LINE_CHARS) {
          lineCharsTruncated++;
          lineText =
            lineText.slice(0, MAX_LINE_CHARS) +
            ` ... [Line truncated: ${selectedLines[i].length} chars total]`;
        }
        const formatted = `${lineNum}: ${lineText}`;
        if (totalOutputChars + formatted.length > MAX_OUTPUT_CHARS && formattedLinesList.length > 0) {
          charsBudgetTruncated = true;
          break;
        }
        formattedLinesList.push(formatted);
        totalOutputChars += formatted.length + 1;
        actualEnd = lineNum;
      }

      let result = `File: ${args.path}\n`;
      result += `Lines: ${start} to ${actualEnd} of ${totalLines}${bytesTruncated ? "+" : ""} (${stats.size} bytes)\n\n`;
      result += formattedLinesList.join("\n");

      const warnings: string[] = [];
      if (bytesTruncated) {
        warnings.push(`file size (${stats.size} bytes) exceeded ${MAX_READ_BYTES}-byte read cap`);
      }
      if (linesTruncated) {
        warnings.push(`truncated to first ${MAX_UNTRUNCATED_LINES} lines`);
      }
      if (charsBudgetTruncated) {
        warnings.push(`output truncated at ${MAX_OUTPUT_CHARS} characters (stopped at line ${actualEnd})`);
      }
      if (lineCharsTruncated > 0) {
        warnings.push(`${lineCharsTruncated} long/minified line(s) truncated to ${MAX_LINE_CHARS} chars`);
      }

      if (warnings.length > 0) {
        result += `\n\n[Truncation Metadata: ${warnings.join("; ")}. Use startLine/endLine to read specific ranges.]`;
      }

      return result;
    } catch (error: any) {
      return `Error reading file: ${error.message}`;
    }
  }
};
