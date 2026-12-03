import { For, Show } from "solid-js";
import { CommandDefinition } from "../commands/types";
import { ThemeTokens } from "../theme/tokens";

export interface SlashSuggestionsProps {
  commands: CommandDefinition[];
  selectedIndex: number;
  theme: ThemeTokens;
}

export function SlashSuggestions(props: SlashSuggestionsProps) {
  return (
    <Show when={props.commands.length > 0}>
      <box
        flexDirection="column"
        width="100%"
        paddingLeft={1}
        paddingRight={1}
      >
        <box
          flexDirection="column"
          border
          borderColor={props.theme.border}
          backgroundColor={props.theme.surfaceElevated}
          paddingLeft={1}
          paddingRight={1}
        >
          <For each={props.commands.slice(0, 7)}>
            {(cmd, idx) => {
              const isSelected = () => idx() === props.selectedIndex;
              return (
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  backgroundColor={isSelected() ? props.theme.surface : props.theme.surfaceElevated}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <box flexDirection="row" gap={2}>
                    <text fg={isSelected() ? props.theme.accent : props.theme.text}>
                      {isSelected() ? "▸" : " "} /{cmd.name}
                    </text>
                    <text fg={props.theme.textMuted}>{cmd.description}</text>
                  </box>
                  <Show when={cmd.shortcut}>
                    <text fg={props.theme.textMuted}>{cmd.shortcut}</text>
                  </Show>
                </box>
              );
            }}
          </For>
          <text fg={props.theme.textMuted}>
            Up/Down navigate · Tab complete · Enter run · Esc dismiss
          </text>
        </box>
      </box>
    </Show>
  );
}
