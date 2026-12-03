import { ConversationMessage } from "../events/uiEvents";
import { ThemeTokens } from "../theme/tokens";

export interface MessageProps {
  message: ConversationMessage;
  roleLabel: string;
  theme: ThemeTokens;
}

export function Message(props: MessageProps) {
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

  return (
    <box flexDirection="column" marginBottom={1} paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" gap={1}>
        <text fg={headerColor()}>{headerText()}</text>
        {props.message.streaming && <text fg={props.theme.textMuted}>…</text>}
      </box>
      <text fg={props.theme.text}>{props.message.content}</text>
    </box>
  );
}
