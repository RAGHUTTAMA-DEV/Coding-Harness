import { For, Show } from "solid-js";
import { ToolActivityItem } from "../events/uiEvents";
import { SessionTabState } from "../state/appStore";
import { ThemeTokens } from "../theme/tokens";

export interface SidebarProps {
  tabs: SessionTabState[];
  activeTabId: string;
  filesChanged: string[];
  toolActivities: ToolActivityItem[];
  theme: ThemeTokens;
}

export function Sidebar(props: SidebarProps) {
  return (
    <box
      width={28}
      height="100%"
      border
      borderColor={props.theme.border}
      backgroundColor={props.theme.surface}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <text fg={props.theme.accent}>Session Context</text>
      <box flexDirection="column">
        <text fg={props.theme.textMuted}>Tabs ({props.tabs.length})</text>
        <For each={props.tabs.slice(0, 5)}>
          {(tab) => (
            <text fg={tab.id === props.activeTabId ? props.theme.text : props.theme.textMuted}>
              {tab.id === props.activeTabId ? "▸" : " "} {tab.title}
            </text>
          )}
        </For>
      </box>
      <box flexDirection="column">
        <text fg={props.theme.textMuted}>Changed Files ({props.filesChanged.length})</text>
        <Show
          when={props.filesChanged.length > 0}
          fallback={<text fg={props.theme.textMuted}>  None</text>}
        >
          <For each={props.filesChanged.slice(0, 8)}>
            {(f) => <text fg={props.theme.info}>  {f}</text>}
          </For>
        </Show>
      </box>
      <box flexDirection="column">
        <text fg={props.theme.textMuted}>Tools Run ({props.toolActivities.length})</text>
        <For each={props.toolActivities.slice(-4)}>
          {(t) => (
            <text fg={t.state === "failed" ? props.theme.error : props.theme.textMuted}>
              {t.state === "succeeded" ? "✓" : t.state === "running" ? "◉" : "·"} {t.name}
            </text>
          )}
        </For>
      </box>
    </box>
  );
}
