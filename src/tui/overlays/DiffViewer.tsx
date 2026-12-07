import { exec } from "child_process";
import { For, Show, createSignal, onMount } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { SecretScanner } from "../../guardrails/secretScanner";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface DiffViewerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

function runGit(cmd: string, cwd: string): Promise<string> {
  return new Promise((resolve) => {
    exec(cmd, { cwd, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) {
        resolve(stderr || err.message);
        return;
      }
      resolve(stdout);
    });
  });
}

export function DiffViewer(props: DiffViewerProps) {
  const [lines, setLines] = createSignal<string[]>([]);
  const [loading, setLoading] = createSignal(true);

  onMount(async () => {
    try {
      const cwd = props.controller.runtime.cwd;
      const diff = await runGit("git diff", cwd);
      const staged = await runGit("git diff --cached", cwd);
      const combined = [staged ? "# Staged\n" + staged : "", diff ? "# Unstaged\n" + diff : ""]
        .filter(Boolean)
        .join("\n");
      const redacted = SecretScanner.redact(combined);
      setLines(redacted ? redacted.split(/\r?\n/).slice(0, 500) : []);
    } finally {
      setLoading(false);
    }
  });

  useKeyboard((key) => {
    if (key.name === "escape" || key.name === "q") {
      props.controller.closeOverlay();
    }
  });

  const lineColor = (line: string) => {
    if (line.startsWith("+") && !line.startsWith("+++")) return props.theme.diffAdd;
    if (line.startsWith("-") && !line.startsWith("---")) return props.theme.diffRemove;
    if (line.startsWith("@@") || line.startsWith("diff --git")) return props.theme.info;
    return props.theme.text;
  };

  return (
    <box
      position="absolute"
      top={2}
      left={3}
      right={3}
      bottom={3}
      border
      borderColor={props.theme.accent}
      backgroundColor={props.theme.surfaceElevated}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.accent}>Workspace Diff Viewer</text>
        <text fg={props.theme.textMuted}>Esc / q to close</text>
      </box>
      <Show when={loading()}>
        <text fg={props.theme.textMuted}>Loading git diff...</text>
      </Show>
      <Show when={!loading()}>
        <Show
          when={lines().length > 0}
          fallback={<text fg={props.theme.textMuted}>No uncommitted changes in workspace.</text>}
        >
          <scrollbox flexGrow={1}>
            <For each={lines()}>
              {(line) => <text fg={lineColor(line)}>{line}</text>}
            </For>
          </scrollbox>
        </Show>
      </Show>
    </box>
  );
}
