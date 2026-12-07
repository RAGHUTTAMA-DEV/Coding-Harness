import { For, Show } from "solid-js";
import { SessionTabState } from "../state/appStore";
import { ThemeTokens } from "../theme/tokens";

export interface TabBarProps {
  tabs: SessionTabState[];
  activeTabId: string;
  theme: ThemeTokens;
}

export function TabBar(props: TabBarProps) {
  return (
    <Show when={props.tabs.length > 1}>
      <box
        height={1}
        width="100%"
        flexDirection="row"
        gap={1}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={props.theme.surface}
      >
        <For each={props.tabs}>
          {(tab, idx) => {
            const active = () => tab.id === props.activeTabId;
            return (
              <box
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={active() ? props.theme.surfaceElevated : props.theme.surface}
              >
                <text fg={active() ? props.theme.accent : props.theme.textMuted}>
                  {active() ? "●" : "○"} {idx() + 1}: {tab.title}
                </text>
              </box>
            );
          }}
        </For>
      </box>
    </Show>
  );
}
