import { For, createSignal } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { isNoColorEnabled, listAvailableThemes } from "../theme";
import { ThemeTokens } from "../theme/tokens";

export interface ThemePickerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function ThemePicker(props: ThemePickerProps) {
  const themes = listAvailableThemes();
  const initialIdx = Math.max(
    0,
    themes.findIndex((t) => t.id === props.controller.store.state.theme)
  );
  const [selectedIndex, setSelectedIndex] = createSignal(initialIdx);

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
      return;
    }
    if (key.name === "up") {
      setSelectedIndex((i) => (i - 1 + themes.length) % themes.length);
      return;
    }
    if (key.name === "down") {
      setSelectedIndex((i) => (i + 1) % themes.length);
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      const chosen = themes[selectedIndex()];
      if (chosen) {
        props.controller.setTheme(chosen.id);
      }
      props.controller.closeOverlay();
    }
  });

  return (
    <box
      position="absolute"
      top={4}
      left={8}
      right={8}
      border
      borderColor={props.theme.accent}
      backgroundColor={props.theme.surfaceElevated}
      padding={1}
      flexDirection="column"
      gap={1}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.accent}>Select Theme</text>
        <text fg={props.theme.textMuted}>Enter select · Esc close</text>
      </box>
      {isNoColorEnabled() && (
        <text fg={props.theme.warning}>
          NO_COLOR is set in your environment; colors are suppressed.
        </text>
      )}
      <box flexDirection="column">
        <For each={themes}>
          {(item, idx) => {
            const selected = () => idx() === selectedIndex();
            const active = () => item.id === props.controller.store.state.theme;
            return (
              <box
                flexDirection="row"
                justifyContent="space-between"
                backgroundColor={selected() ? props.theme.surface : props.theme.surfaceElevated}
                paddingLeft={1}
                paddingRight={1}
              >
                <text fg={selected() ? props.theme.accent : props.theme.text}>
                  {selected() ? "▸" : " "} {item.label}
                </text>
                <text fg={active() ? props.theme.success : props.theme.textMuted}>
                  {active() ? "active" : item.id}
                </text>
              </box>
            );
          }}
        </For>
      </box>
    </box>
  );
}
