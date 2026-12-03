import { For, createSignal } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface ModelPickerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function ModelPicker(props: ModelPickerProps) {
  const models = () => props.controller.runtime.availableModels;
  const initialIdx = Math.max(
    0,
    models().findIndex((m) => m.label === props.controller.store.state.activeModel)
  );
  const [selectedIndex, setSelectedIndex] = createSignal(initialIdx);

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
      return;
    }
    const list = models();
    if (key.name === "up") {
      setSelectedIndex((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
      return;
    }
    if (key.name === "down") {
      setSelectedIndex((i) => (list.length ? (i + 1) % list.length : 0));
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      const choice = list[selectedIndex()];
      if (!choice) return;
      props.controller.closeOverlay();
      void props.controller.switchModel(choice);
    }
  });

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
        <text fg={props.theme.accent}>Select Model</text>
        <text fg={props.theme.textMuted}>Enter select · Esc close</text>
      </box>
      <box flexDirection="column" maxHeight={12}>
        <For each={models()}>
          {(m, idx) => {
            const selected = () => idx() === selectedIndex();
            const isCurrent = () => m.label === props.controller.store.state.activeModel;
            return (
              <box
                flexDirection="row"
                justifyContent="space-between"
                backgroundColor={selected() ? props.theme.surface : props.theme.surfaceElevated}
                paddingLeft={1}
                paddingRight={1}
              >
                <text fg={selected() ? props.theme.accent : props.theme.text}>
                  {selected() ? "▸" : " "} {m.label}
                </text>
                <text fg={isCurrent() ? props.theme.success : props.theme.textMuted}>
                  {isCurrent() ? "active" : m.provider}
                </text>
              </box>
            );
          }}
        </For>
      </box>
    </box>
  );
}
