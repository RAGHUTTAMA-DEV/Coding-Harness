import { For, Show } from "solid-js";
import { ThemeTokens } from "../theme/tokens";

export interface MentionSuggestionsProps {
  files: string[];
  selectedIndex: number;
  theme: ThemeTokens;
}

export function MentionSuggestions(props: MentionSuggestionsProps) {
  return (
    <Show when={props.files.length > 0}>
      <box flexDirection="column" width="100%" paddingLeft={1} paddingRight={1}>
        <box
          flexDirection="column"
          border
          borderColor={props.theme.border}
          backgroundColor={props.theme.surfaceElevated}
          paddingLeft={1}
          paddingRight={1}
        >
          <For each={props.files.slice(0, 7)}>
            {(filePath, idx) => {
              const isSelected = () => idx() === props.selectedIndex;
              return (
                <box
                  flexDirection="row"
                  backgroundColor={isSelected() ? props.theme.surface : props.theme.surfaceElevated}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <text fg={isSelected() ? props.theme.accent : props.theme.text}>
                    {isSelected() ? "▸" : " "} @{filePath}
                  </text>
                </box>
              );
            }}
          </For>
          <text fg={props.theme.textMuted}>
            Up/Down navigate · Tab/Enter attach · Esc dismiss
          </text>
        </box>
      </box>
    </Show>
  );
}
