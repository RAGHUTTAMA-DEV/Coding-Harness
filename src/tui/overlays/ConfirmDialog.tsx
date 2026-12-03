import { PendingConfirmation } from "../events/uiEvents";
import { ThemeTokens } from "../theme/tokens";

export interface ConfirmDialogProps {
  pending: PendingConfirmation;
  theme: ThemeTokens;
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  return (
    <box
      position="absolute"
      top={4}
      left={6}
      right={6}
      border
      borderColor={props.theme.warning}
      backgroundColor={props.theme.surfaceElevated}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <text fg={props.theme.warning}>{props.pending.title}</text>
      <text fg={props.theme.text}>{props.pending.message}</text>
      <text fg={props.theme.textMuted}>
        Press [Y] to {props.pending.confirmLabel || "Confirm"} or [N] / [Esc] to{" "}
        {props.pending.cancelLabel || "Cancel"}
      </text>
    </box>
  );
}
