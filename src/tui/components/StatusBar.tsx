import { RuntimeStatus } from "../events/uiEvents";
import { TokenUsageState } from "../state/appStore";
import { ThemeTokens } from "../theme/tokens";

export interface StatusBarProps {
  workspace: string;
  sessionId: string;
  toolCount: number;
  tokenUsage: TokenUsageState;
  status: RuntimeStatus;
  theme: ThemeTokens;
}

function formatTokens(n: number): string {
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}k`;
  }
  return String(n);
}

export function StatusBar(props: StatusBarProps) {
  const shortSession = () => {
    const id = props.sessionId || "none";
    return id.length > 14 ? id.slice(-10) : id;
  };

  const tokenText = () =>
    `${formatTokens(props.tokenUsage.used)} / ${formatTokens(props.tokenUsage.limit)} tokens`;

  return (
    <box
      height={1}
      width="100%"
      flexDirection="row"
      justifyContent="space-between"
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={props.theme.surface}
    >
      <text fg={props.theme.textMuted}>
        {props.workspace} · session {shortSession()} · {props.toolCount} tools
      </text>
      <text fg={props.theme.textMuted}>
        {tokenText()} · Ctrl+P palette · /help
      </text>
    </box>
  );
}
