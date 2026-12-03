import { For, Show, createMemo, createSignal } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface HelpDialogProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function HelpDialog(props: HelpDialogProps) {
  const [query, setQuery] = createSignal("");
  const commands = createMemo(() => props.controller.commandRegistry.search(query()));

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
    }
  });

  return (
    <box
      position="absolute"
      top={2}
      left={4}
      right={4}
      bottom={3}
      border
      borderColor={props.theme.accent}
      backgroundColor={props.theme.surfaceElevated}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.accent}>Coding-Harness Help & Commands</text>
        <text fg={props.theme.textMuted}>Esc to close</text>
      </box>
      <box border borderColor={props.theme.border} backgroundColor={props.theme.surface} paddingLeft={1}>
        <input
          focused
          placeholder="Filter commands..."
          value={query()}
          onInput={(val: string) => setQuery(val)}
          textColor={props.theme.text}
          backgroundColor={props.theme.surface}
        />
      </box>
      <scrollbox flexGrow={1}>
        <For each={commands()}>
          {(cmd) => (
            <box flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1}>
              <box flexDirection="row" gap={2}>
                <text fg={props.theme.accent}>/{cmd.name}</text>
                <text fg={props.theme.text}>{cmd.description}</text>
              </box>
              <text fg={props.theme.textMuted}>{cmd.shortcut || cmd.category}</text>
            </box>
          )}
        </For>
        <Show when={commands().length === 0}>
          <text fg={props.theme.textMuted}>No matching commands.</text>
        </Show>
      </scrollbox>
      <text fg={props.theme.textMuted}>
        Shortcuts: Ctrl+P palette · Shift+Enter / Ctrl+J newline · Esc interrupt/close · Ctrl+C exit
      </text>
    </box>
  );
}
