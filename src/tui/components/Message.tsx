import { For, Show, createMemo } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { ConversationMessage } from "../events/uiEvents";
import { renderMarkdownToLines } from "../renderers/markdown";
import { ThemeTokens } from "../theme/tokens";

export interface MessageProps {
  message: ConversationMessage;
  roleLabel: string;
  theme: ThemeTokens;
}

export function Message(props: MessageProps) {
  const dimensions = useTerminalDimensions();

  const headerText = () => {
    if (props.message.role === "user") return "You";
    if (props.message.role === "assistant") return `Harness · ${props.roleLabel}`;
    return "System";
  };

  const headerColor = () => {
    if (props.message.role === "user") return props.theme.accent;
    if (props.message.role === "assistant") return props.theme.success;
    return props.theme.warning;
  };

  const renderedLines = createMemo(() => {
    if (props.message.role !== "assistant") {
      return props.message.content.split(/\r?\n/);
    }
    const width = Math.max(28, (dimensions()?.width || 80) - 4);
    return renderMarkdownToLines(props.message.content, width);
  });

  return (
    <box flexDirection="column" marginBottom={1} paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" gap={1}>
        <text fg={headerColor()}>{headerText()}</text>
        <Show when={props.message.streaming}>
          <text fg={props.theme.textMuted}>…</text>
        </Show>
      </box>
      <For each={renderedLines()}>
        {(line) => (
          <text
            fg={
              line.startsWith("  ┌─") || line.startsWith("  └─") || line.startsWith("  │")
                ? props.theme.info
                : line.startsWith("#")
                ? props.theme.accent
                : props.theme.text
            }
          >
            {line}
          </text>
        )}
      </For>
    </box>
  );
}
