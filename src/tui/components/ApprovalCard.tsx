import { Show } from "solid-js";
import { PendingApproval } from "../events/uiEvents";
import { ThemeTokens } from "../theme/tokens";

export interface ApprovalCardProps {
  pending: PendingApproval;
  theme: ThemeTokens;
}

export function ApprovalCard(props: ApprovalCardProps) {
  const req = () => props.pending.request;
  const target = () => {
    const args = req().args || {};
    if (typeof args.path === "string") return args.path;
    if (typeof args.command === "string") return args.command;
    return JSON.stringify(args).slice(0, 120);
  };

  return (
    <box
      position="absolute"
      top={3}
      left={4}
      right={4}
      border
      borderColor={props.theme.warning}
      backgroundColor={props.theme.surfaceElevated}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <text fg={props.theme.warning}>
        Permission Request [{req().risk} Risk]
      </text>
      <text fg={props.theme.text}>Operation: {req().toolName}</text>
      <text fg={props.theme.info}>Target: {target()}</text>
      <text fg={props.theme.textMuted}>Workspace: {req().workspaceDir}</text>
      <Show when={req().reason}>
        <text fg={props.theme.textMuted}>Reason: {req().reason}</text>
      </Show>
      <Show when={req().diffPreview}>
        <box
          border
          borderColor={props.theme.border}
          backgroundColor={props.theme.surface}
          padding={1}
          maxHeight={10}
        >
          <text fg={props.theme.text}>{req().diffPreview}</text>
        </box>
      </Show>
      <text fg={props.theme.text}>
        Press [Y] to Approve or [N] / [Esc] to Deny
      </text>
    </box>
  );
}
