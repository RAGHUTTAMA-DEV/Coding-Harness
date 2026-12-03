import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface StatusDialogProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function StatusDialog(props: StatusDialogProps) {
  const { state } = props.controller.store;
  const mcp = props.controller.runtime.mcpSummary;

  useKeyboard((key) => {
    if (key.name === "escape" || key.name === "return" || key.name === "enter") {
      props.controller.closeOverlay();
    }
  });

  return (
    <box
      position="absolute"
      top={3}
      left={6}
      right={6}
      border
      borderColor={props.theme.accent}
      backgroundColor={props.theme.surfaceElevated}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.accent}>Runtime Status</text>
        <text fg={props.theme.textMuted}>Esc to close</text>
      </box>
      <text fg={props.theme.text}>Workspace: {state.activeWorkspace}</text>
      <text fg={props.theme.text}>Session ID: {state.activeSessionId}</text>
      <text fg={props.theme.text}>Active Role: {state.activeAgentRole}</text>
      <text fg={props.theme.text}>Model: {state.activeModel}</text>
      <text fg={props.theme.text}>Execution Mode: {state.executionMode}</text>
      <text fg={props.theme.text}>Runtime State: {state.runtimeStatus}</text>
      <text fg={props.theme.text}>
        Tokens: {state.tokenUsage.used} / {state.tokenUsage.limit}
      </text>
      <text fg={props.theme.text}>
        Tools: {state.toolCount} · MCP connected: {mcp.connected.length} (
        {mcp.toolCount} tools, {mcp.failed.length} failed)
      </text>
    </box>
  );
}
