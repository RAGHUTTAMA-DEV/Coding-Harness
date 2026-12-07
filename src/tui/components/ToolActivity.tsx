import { Show } from "solid-js";
import { ToolActivityItem } from "../events/uiEvents";
import { ThemeTokens } from "../theme/tokens";

export interface ToolActivityProps {
  item: ToolActivityItem;
  showDetails: boolean;
  theme: ThemeTokens;
}

function stateBadge(
  state: ToolActivityItem["state"],
  theme: ThemeTokens
): { symbol: string; color: string; label: string } {
  switch (state) {
    case "succeeded":
      return { symbol: "✓", color: theme.success, label: "done" };
    case "running":
      return { symbol: "◉", color: theme.info, label: "Running..." };
    case "queued":
      return { symbol: "○", color: theme.textMuted, label: "Queued" };
    case "failed":
      return { symbol: "✖", color: theme.error, label: "Failed" };
    case "denied":
      return { symbol: "⊘", color: theme.warning, label: "Denied" };
    case "cancelled":
      return { symbol: "■", color: theme.textMuted, label: "Cancelled" };
  }
}

export function ToolActivity(props: ToolActivityProps) {
  const badge = () => stateBadge(props.item.state, props.theme);
  const durationLabel = () => {
    if (props.item.state === "running") return badge().label;
    if (props.item.durationMs !== undefined) return `${props.item.durationMs} ms`;
    return badge().label;
  };

  const expanded = () =>
    props.showDetails ||
    Boolean(props.item.expanded) ||
    props.item.state === "failed" ||
    props.item.state === "denied";

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={1} marginBottom={0}>
      <box flexDirection="row" justifyContent="space-between" gap={2}>
        <box flexDirection="row" gap={1}>
          <text fg={badge().color}>{badge().symbol}</text>
          <text fg={props.theme.text}>{props.item.name}</text>
          <text fg={props.theme.textMuted}>{props.item.summary}</text>
        </box>
        <text fg={props.theme.textMuted}>{durationLabel()}</text>
      </box>
      <Show when={expanded()}>
        <box flexDirection="column" paddingLeft={2}>
          <Show when={props.showDetails && props.item.argsSummary}>
            <text fg={props.theme.textMuted}>args: {props.item.argsSummary}</text>
          </Show>
          <Show when={props.item.outputPreview}>
            <text
              fg={
                props.item.state === "failed"
                  ? props.theme.error
                  : props.item.state === "denied"
                  ? props.theme.warning
                  : props.theme.textMuted
              }
            >
              {props.item.outputPreview}
            </text>
          </Show>
        </box>
      </Show>
    </box>
  );
}
