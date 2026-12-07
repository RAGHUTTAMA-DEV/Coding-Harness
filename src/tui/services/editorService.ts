import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export interface EditorRunResult {
  status: number | null;
  error?: Error;
}

export type EditorRunner = (
  command: string,
  args: string[]
) => EditorRunResult;

export interface ExternalEditorResult {
  ok: boolean;
  content: string;
  editor: string;
  error?: string;
}

export function parseEditorCommand(rawCommand: string): { command: string; args: string[] } {
  const trimmed = rawCommand.trim();
  const tokens: string[] = [];
  let current = "";
  let inQuotes: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inQuotes) {
      if (ch === inQuotes) {
        inQuotes = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) {
    tokens.push(current);
  }

  return {
    command: tokens[0] || "",
    args: tokens.slice(1)
  };
}

export function resolveEditorCommand(platform: NodeJS.Platform = process.platform): string | null {
  const envEditor = process.env.VISUAL?.trim() || process.env.EDITOR?.trim();
  if (envEditor) return envEditor;
  if (platform === "win32") return "notepad";
  return "vi";
}

export function openExternalEditor(
  initialDraft: string,
  options?: {
    editorCommand?: string;
    runner?: EditorRunner;
    tempDir?: string;
  }
): ExternalEditorResult {
  const editorRaw = options?.editorCommand ?? resolveEditorCommand();
  if (!editorRaw) {
    return {
      ok: false,
      content: initialDraft,
      editor: "",
      error: "No $VISUAL or $EDITOR configured."
    };
  }

  const parsed = parseEditorCommand(editorRaw);
  if (!parsed.command) {
    return {
      ok: false,
      content: initialDraft,
      editor: editorRaw,
      error: `Invalid editor command: "${editorRaw}"`
    };
  }

  const dir = options?.tempDir || os.tmpdir();
  const tempFile = path.join(dir, `coding-harness-draft-${Date.now()}.md`);

  try {
    fs.writeFileSync(tempFile, initialDraft, "utf-8");

    const runner: EditorRunner =
      options?.runner ||
      ((cmd, args) => {
        const res = spawnSync(cmd, args, {
          stdio: "inherit",
          shell: process.platform === "win32" && !cmd.includes(" ")
        });
        return { status: res.status, error: res.error };
      });

    const result = runner(parsed.command, [...parsed.args, tempFile]);
    if (result.error || result.status !== 0) {
      return {
        ok: false,
        content: initialDraft,
        editor: editorRaw,
        error: result.error
          ? result.error.message
          : `Editor exited with status ${result.status}`
      };
    }

    const updated = fs.readFileSync(tempFile, "utf-8");
    return {
      ok: true,
      content: updated.replace(/\r\n/g, "\n"),
      editor: editorRaw
    };
  } catch (err: any) {
    return {
      ok: false,
      content: initialDraft,
      editor: editorRaw,
      error: err?.message || String(err)
    };
  } finally {
    try {
      if (fs.existsSync(tempFile)) {
        fs.unlinkSync(tempFile);
      }
    } catch {
      // Best-effort temp cleanup
    }
  }
}
