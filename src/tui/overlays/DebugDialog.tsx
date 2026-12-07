import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { SecretScanner } from "../../guardrails/secretScanner";
import { ApplicationController } from "../services/applicationController";
import { getUserSettingsPath } from "../services/settingsService";
import { isNoColorEnabled } from "../theme";
import { ThemeTokens } from "../theme/tokens";

export interface DebugDialogProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function DebugDialog(props: DebugDialogProps) {
  const dimensions = useTerminalDimensions();
  const { state } = props.controller.store;
  const mcpStatus = props.controller.runtime.mcpManager.getStatus();

  useKeyboard((key) => {
    if (key.name === "escape" || key.name === "return" || key.name === "enter") {
      props.controller.closeOverlay();
    }
  });

  const lastError = () =>
    state.lastError ? SecretScanner.redact(state.lastError) : "None";

  return (
    <box
      position="absolute"
      top={2}
      left={4}
      right={4}
      border
      borderColor={props.theme.accent}
      backgroundColor={props.theme.surfaceElevated}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.accent}>Sanitized Diagnostics</text>
        <text fg={props.theme.textMuted}>Esc to close</text>
      </box>
      <text fg={props.theme.text}>
        Runtime: Bun {typeof Bun !== "undefined" ? Bun.version : process.version} · {process.platform}/{process.arch}
      </text>
      <text fg={props.theme.text}>
        Terminal: {dimensions()?.width ?? 0}x{dimensions()?.height ?? 0} · NO_COLOR={String(isNoColorEnabled())}
      </text>
      <text fg={props.theme.text}>
        Settings Path: {getUserSettingsPath()}
      </text>
      <text fg={props.theme.text}>
        Active Provider/Model: {state.activeModel}
      </text>
      <text fg={props.theme.text}>
        MCP Servers: {mcpStatus.length} configured ({mcpStatus.filter((s) => s.state === "CONNECTED").length} connected)
      </text>
      <text fg={state.lastError ? props.theme.error : props.theme.textMuted}>
        Recent Error: {lastError()}
      </text>
    </box>
  );
}
