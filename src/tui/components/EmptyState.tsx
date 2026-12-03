import { ThemeTokens } from "../theme/tokens";

export interface EmptyStateProps {
  workspace: string;
  model: string;
  role: string;
  toolCount: number;
  theme: ThemeTokens;
}

export function EmptyState(props: EmptyStateProps) {
  return (
    <box
      flexGrow={1}
      flexDirection="column"
      justifyContent="center"
      alignItems="center"
      padding={2}
      gap={1}
    >
      <text fg={props.theme.accent}>Coding-Harness</text>
      <text fg={props.theme.textMuted}>
        {props.role} · {props.model} · {props.toolCount} tools ready
      </text>
      <text fg={props.theme.textMuted}>Workspace: {props.workspace}</text>
      <box marginTop={1} flexDirection="column" alignItems="center">
        <text fg={props.theme.text}>Type a prompt below and press Enter to begin.</text>
        <text fg={props.theme.textMuted}>Shift+Enter / Ctrl+J for newline · /exit to quit · Esc to interrupt</text>
      </box>
    </box>
  );
}
