import { ParseCommandResult } from "./types";

/**
 * Parses a slash command string like `/snapshot create "before refactor"`.
 * Preserves raw input and returns an explicit error on unclosed quotes.
 */
export function parseSlashCommand(input: string): ParseCommandResult {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) {
    return { kind: "not-command" };
  }

  const withoutSlash = trimmed.slice(1);
  if (!withoutSlash || /^\s/.test(withoutSlash)) {
    return {
      kind: "error",
      error: "Empty command name. Type /help to see available commands.",
      rawInput: input
    };
  }

  const tokens: string[] = [];
  let current = "";
  let inQuotes: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < withoutSlash.length; i++) {
    const ch = withoutSlash[i];

    if (inQuotes) {
      if (ch === "\\" && i + 1 < withoutSlash.length) {
        const next = withoutSlash[i + 1];
        if (next === inQuotes || next === "\\") {
          current += next;
          i++;
          continue;
        }
      }
      if (ch === inQuotes) {
        inQuotes = null;
        continue;
      }
      current += ch;
      hasToken = true;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuotes = ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (inQuotes !== null) {
    return {
      kind: "error",
      error: `Unclosed ${inQuotes} quote in command arguments.`,
      rawInput: input
    };
  }

  if (hasToken) {
    tokens.push(current);
  }

  const commandName = (tokens[0] || "").toLowerCase();
  const args = tokens.slice(1);
  const firstSpaceIdx = withoutSlash.search(/\s/);
  const rawArgs = firstSpaceIdx === -1 ? "" : withoutSlash.slice(firstSpaceIdx).trim();

  return {
    kind: "parsed",
    command: {
      commandName,
      args,
      rawArgs,
      rawInput: input
    }
  };
}
