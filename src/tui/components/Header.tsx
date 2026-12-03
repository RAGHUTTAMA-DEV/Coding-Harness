import * as path from "path";
import { RuntimeStatus } from "../events/uiEvents";
import { ThemeTokens } from "../theme/tokens";

export interface HeaderProps {
  workspace: string;
  status: RuntimeStatus;
  theme: ThemeTokens;
  version?: string;
}

function statusIndicator(status: RuntimeStatus, theme: ThemeTokens): { symbol: string; color: string } {
  switch (status) {
    case "Ready":
      return { symbol: "●", color: theme.success };
    case "Thinking":
    case "Running tools":
      return { symbol: "◉", color: theme.info };
    case "Waiting for approval":
      return { symbol: "▲", color: theme.warning };
    case "Interrupted":
      return { symbol: "■", color: theme.warning };
    case "Error":
      return { symbol: "✖", color: theme.error };
  }
}

export function Header(props: HeaderProps) {
  const projectName = () => path.basename(props.workspace) || props.workspace;
  const indicator = () => statusIndicator(props.status, props.theme);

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
      <box flexDirection="row" gap={2}>
        <text fg={props.theme.accent}>CODING-HARNESS</text>
        <text fg={props.theme.textMuted}>{projectName()}</text>
      </box>
      <box flexDirection="row" gap={2}>
        <text fg={indicator().color}>
          {indicator().symbol} {props.status}
        </text>
        <text fg={props.theme.textMuted}>{props.version || "v3"}</text>
      </box>
    </box>
  );
}
