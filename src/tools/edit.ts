import * as fs from "fs/promises";
import * as path from "path";
import { Tool, ToolExecutionContext } from "./types";
import {
  atomicWriteFile,
  computeContentHash,
  recordFileRead,
  verifyFileEditable
} from "./fileState";

export interface SingleEdit {
  search: string;
  replace: string;
  startLine?: number;
  endLine?: number;
  replace_all?: boolean;
}

export interface EditArgs {
  search?: string;
  replace?: string;
  startLine?: number;
  endLine?: number;
  replace_all?: boolean;
  edits?: SingleEdit[];
  reason?: string;
}

export const editTool: Tool = {
  name: "edit_file",
  description:
    "Edit a file by replacing one or more text blocks. Supports single search/replace (with optional startLine/endLine and replace_all) or an atomic 'edits' array for multi-hunk changes in one operation. Requires the file to be read first in the current run.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The absolute or relative path to the file to edit."
      },
      search: {
        type: "string",
        description: "The exact block of code to search for (required unless 'edits' is provided)."
      },
      replace: {
        type: "string",
        description: "The block of code to replace the search block with (required unless 'edits' is provided)."
      },
      startLine: {
        type: "integer",
        description: "The starting line number of the block to replace (1-indexed, optional)."
      },
      endLine: {
        type: "integer",
        description: "The ending line number of the block to replace (1-indexed, inclusive, optional)."
      },
      replace_all: {
        type: "boolean",
        description: "If true, replace all occurrences of the search block instead of requiring uniqueness."
      },
      edits: {
        type: "array",
        description: "Optional list of edits to apply atomically in sequence.",
        items: {
          type: "object",
          properties: {
            search: { type: "string" },
            replace: { type: "string" },
            startLine: { type: "integer" },
            endLine: { type: "integer" },
            replace_all: { type: "boolean" }
          },
          required: ["search", "replace"]
        }
      },
      reason: {
        type: "string",
        description: "Optional brief explanation for why this edit is being made."
      }
    },
    required: ["path"]
  },
  isMutating: true,
  metadata: { effect: "write", concurrency: "serial", idempotent: false },
  async run(
    args: { path: string } & EditArgs,
    context?: ToolExecutionContext
  ): Promise<string> {
    try {
      const baseDir = context?.cwd || process.cwd();
      const targetPath = path.resolve(baseDir, args.path);

      try {
        await fs.access(targetPath);
      } catch {
        return `Error: File not found at '${args.path}'.`;
      }

      const editCheck = await verifyFileEditable(context, targetPath, args.path);
      if (!editCheck.ok) {
        return editCheck.error;
      }

      const content = await fs.readFile(targetPath, "utf-8");

      const result = applyEditContent(content, args);
      if (!result.success) {
        return result.error;
      }

      await atomicWriteFile(targetPath, result.newContent);
      const stats = await fs.stat(targetPath);
      recordFileRead(context, targetPath, stats, computeContentHash(result.newContent));

      return result.message;
    } catch (error: any) {
      return `Error editing file: ${error.message}`;
    }
  }
};

export function applyEditContent(
  content: string,
  args: EditArgs
): { success: true; newContent: string; message: string } | { success: false; error: string } {
  if (args.edits !== undefined) {
    if (!Array.isArray(args.edits) || args.edits.length === 0) {
      return {
        success: false,
        error: "Error: 'edits' must be a non-empty array of edit operations."
      };
    }

    let workingContent = content;
    const summaries: string[] = [];

    for (let i = 0; i < args.edits.length; i++) {
      const step = args.edits[i];
      if (typeof step.search !== "string" || typeof step.replace !== "string") {
        return {
          success: false,
          error: `Error in edit #${i + 1}: 'search' and 'replace' must be strings.`
        };
      }
      const res = applySingleEdit(workingContent, step);
      if (!res.success) {
        return {
          success: false,
          error: `Error in edit #${i + 1}: ${res.error.replace(/^Error:\s*/i, "")}`
        };
      }
      workingContent = res.newContent;
      summaries.push(`#${i + 1}: ${res.message.replace(/^Success:\s*/i, "")}`);
    }

    return {
      success: true,
      newContent: workingContent,
      message: `Success: Applied ${args.edits.length} edit(s) atomically (${summaries.join("; ")}).`
    };
  }

  if (typeof args.search !== "string" || typeof args.replace !== "string") {
    return {
      success: false,
      error: "Error: Either 'edits' or both 'search' and 'replace' must be provided."
    };
  }

  return applySingleEdit(content, {
    search: args.search,
    replace: args.replace,
    startLine: args.startLine,
    endLine: args.endLine,
    replace_all: args.replace_all
  });
}

function applySingleEdit(
  content: string,
  args: SingleEdit
): { success: true; newContent: string; message: string } | { success: false; error: string } {
  if (args.search === "") {
    return {
      success: false,
      error: "Error: 'search' cannot be empty."
    };
  }

  const countOccurrences = (str: string, subStr: string) => {
    if (subStr.length === 0) return 0;
    let count = 0;
    let pos = 0;
    while ((pos = str.indexOf(subStr, pos)) !== -1) {
      count++;
      pos += subStr.length;
    }
    return count;
  };

  const normalize = (str: string) => str.replace(/\r\n/g, "\n");
  const cleanLine = (line: string) => line.trim().replace(/\s+/g, " ");

  const crlfCount = (content.match(/\r\n/g) || []).length;
  const lfCount = (content.match(/[^\r]\n/g) || []).length;
  const useCrlf = crlfCount > lfCount;

  const contentLines = content.split(/\r?\n/);

  // 1. Line-Targeted Mode
  if (args.startLine !== undefined || args.endLine !== undefined) {
    const startLine = args.startLine !== undefined ? args.startLine : 1;
    const endLine = args.endLine !== undefined ? args.endLine : contentLines.length;

    if (startLine < 1 || endLine < startLine || startLine > contentLines.length) {
      return {
        success: false,
        error: `Error: Invalid line range specifying startLine = ${args.startLine}, endLine = ${args.endLine} (file has ${contentLines.length} lines).`
      };
    }

    if (args.replace_all) {
      const rangeStr = contentLines.slice(startLine - 1, endLine).join("\n");
      const normSearch = normalize(args.search);
      const normReplace = normalize(args.replace);
      const count = countOccurrences(rangeStr, normSearch);
      if (count > 0) {
        const replacedRange = rangeStr.split(normSearch).join(normReplace);
        const beforeLines = contentLines.slice(0, startLine - 1);
        const afterLines = contentLines.slice(endLine);
        const newNormalizedContent = [...beforeLines, replacedRange, ...afterLines].join("\n");
        const finalContent = useCrlf ? newNormalizedContent.replace(/\n/g, "\r\n") : newNormalizedContent;
        return {
          success: true,
          newContent: finalContent,
          message: `Success: Edited file successfully (${count} occurrence(s) replaced in lines ${startLine}-${endLine}).`
        };
      }
    }

    const checkRangeMatch = (
      start: number,
      end: number
    ): { matches: boolean; type: "exact" | "whitespace" | "none" } => {
      if (start < 1 || end > contentLines.length || start > end) {
        return { matches: false, type: "none" };
      }
      const rangeLines = contentLines.slice(start - 1, end);
      const rangeStr = rangeLines.join("\n");

      if (normalize(rangeStr) === normalize(args.search)) {
        return { matches: true, type: "exact" };
      }

      const searchLines = normalize(args.search).split("\n");
      if (searchLines.length === rangeLines.length) {
        let match = true;
        for (let i = 0; i < searchLines.length; i++) {
          if (cleanLine(rangeLines[i]) !== cleanLine(searchLines[i])) {
            match = false;
            break;
          }
        }
        if (match) {
          return { matches: true, type: "whitespace" };
        }
      }

      return { matches: false, type: "none" };
    };

    const directMatch = checkRangeMatch(startLine, endLine);
    if (directMatch.matches) {
      const beforeLines = contentLines.slice(0, startLine - 1);
      const afterLines = contentLines.slice(endLine);
      const newNormalizedContent = [...beforeLines, normalize(args.replace), ...afterLines].join("\n");
      const finalContent = useCrlf ? newNormalizedContent.replace(/\n/g, "\r\n") : newNormalizedContent;
      return {
        success: true,
        newContent: finalContent,
        message: `Success: Edited file successfully (${directMatch.type} match replaced at lines ${startLine}-${endLine}).`
      };
    }

    const maxOffset = 10;
    const offsetMatches: { offset: number; type: "exact" | "whitespace" | "none" }[] = [];

    for (let offset = 1; offset <= maxOffset; offset++) {
      for (const sign of [1, -1]) {
        const shift = offset * sign;
        const matchResult = checkRangeMatch(startLine + shift, endLine + shift);
        if (matchResult.matches) {
          offsetMatches.push({ offset: shift, type: matchResult.type });
        }
      }
    }

    if (offsetMatches.length === 1) {
      const { offset, type } = offsetMatches[0];
      const newStart = startLine + offset;
      const newEnd = endLine + offset;
      const beforeLines = contentLines.slice(0, newStart - 1);
      const afterLines = contentLines.slice(newEnd);
      const newNormalizedContent = [...beforeLines, normalize(args.replace), ...afterLines].join("\n");
      const finalContent = useCrlf ? newNormalizedContent.replace(/\n/g, "\r\n") : newNormalizedContent;
      return {
        success: true,
        newContent: finalContent,
        message: `Success: Edited file successfully (${type} match replaced at lines ${newStart}-${newEnd}, shifted from expected lines ${startLine}-${endLine} by ${offset} lines).`
      };
    }

    if (offsetMatches.length > 1) {
      return {
        success: false,
        error: `Error: Multiple matching ranges found for the search block within the sliding window around lines ${startLine}-${endLine}. Please provide more context or verify the search block.`
      };
    }

    const actualRangeSnippet = contentLines.slice(startLine - 1, Math.min(contentLines.length, endLine)).join("\n");
    return {
      success: false,
      error: `Error: The search block could not be found near lines ${startLine}-${endLine}.
Actual lines ${startLine}-${endLine}:
${actualRangeSnippet}

Expected search block:
${args.search}

If you are unsure of the file content, run 'read_file' first to inspect the exact indentation and spacing.`
    };
  }

  // 2. Global Search Mode
  let occurrences = countOccurrences(content, args.search);
  if (occurrences === 1) {
    const updatedContent = content.replace(args.search, args.replace);
    return {
      success: true,
      newContent: updatedContent,
      message: `Success: Edited file successfully (exact match replaced).`
    };
  }
  if (occurrences > 1 && args.replace_all) {
    const updatedContent = content.split(args.search).join(args.replace);
    return {
      success: true,
      newContent: updatedContent,
      message: `Success: Edited file successfully (${occurrences} exact occurrences replaced).`
    };
  }

  const normalizedContent = normalize(content);
  const normalizedSearch = normalize(args.search);
  const normalizedReplace = normalize(args.replace);

  occurrences = countOccurrences(normalizedContent, normalizedSearch);
  if (occurrences === 1) {
    const updatedNormalizedContent = normalizedContent.replace(normalizedSearch, normalizedReplace);
    const finalContent = useCrlf ? updatedNormalizedContent.replace(/\n/g, "\r\n") : updatedNormalizedContent;
    return {
      success: true,
      newContent: finalContent,
      message: `Success: Edited file successfully (normalized line-endings match replaced).`
    };
  }

  if (occurrences > 1) {
    if (args.replace_all) {
      const updatedNormalizedContent = normalizedContent.split(normalizedSearch).join(normalizedReplace);
      const finalContent = useCrlf ? updatedNormalizedContent.replace(/\n/g, "\r\n") : updatedNormalizedContent;
      return {
        success: true,
        newContent: finalContent,
        message: `Success: Edited file successfully (${occurrences} normalized occurrences replaced).`
      };
    }
    return {
      success: false,
      error: `Error: Multiple occurrences (${occurrences}) of the search block were found. Please provide more surrounding context to make the search block unique, or set replace_all: true.`
    };
  }

  // Try whitespace-tolerant match
  const searchLines = normalizedSearch.split("\n");
  const cleanSearchLines = searchLines.map(cleanLine);

  const matchIndices: number[] = [];
  const normalizedContentLines = normalizedContent.split("\n");
  for (let i = 0; i <= normalizedContentLines.length - searchLines.length; i++) {
    let match = true;
    for (let j = 0; j < searchLines.length; j++) {
      if (cleanLine(normalizedContentLines[i + j]) !== cleanSearchLines[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      matchIndices.push(i);
      if (args.replace_all) {
        i += searchLines.length - 1; // skip overlapping lines
      }
    }
  }

  if (matchIndices.length === 0) {
    return {
      success: false,
      error: `Error: The search block could not be found. If you are unsure of the file content, run 'read_file' first to inspect the exact indentation and spacing.`
    };
  }

  if (matchIndices.length > 1 && !args.replace_all) {
    return {
      success: false,
      error: `Error: Multiple occurrences (${matchIndices.length}) of the search block were found under whitespace-tolerant matching. Please provide more surrounding context to make the search block unique, or set replace_all: true.`
    };
  }

  // Apply replacements from bottom to top so indices remain valid
  const workingLines = [...normalizedContentLines];
  const replaceLines = normalizedReplace.split("\n");
  for (let k = matchIndices.length - 1; k >= 0; k--) {
    const idx = matchIndices[k];
    workingLines.splice(idx, searchLines.length, ...replaceLines);
  }
  const newNormalizedContent = workingLines.join("\n");
  const finalContent = useCrlf ? newNormalizedContent.replace(/\n/g, "\r\n") : newNormalizedContent;

  return {
    success: true,
    newContent: finalContent,
    message:
      matchIndices.length > 1
        ? `Success: Edited file successfully (${matchIndices.length} whitespace-tolerant occurrences replaced).`
        : `Success: Edited file successfully (whitespace-tolerant match replaced).`
  };
}
