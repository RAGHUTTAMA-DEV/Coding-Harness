import { For, Show, createMemo, createSignal } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { CommandDefinition } from "../commands/types";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface CommandPaletteProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function CommandPalette(props: CommandPaletteProps) {
  const [query, setQuery] = createSignal("");
  const [selectedIndex, setSelectedIndex] = createSignal(0);

  const actions = createMemo(() => {
    const q = query().trim().toLowerCase();
    const all = props.controller.commandRegistry.listPaletteActions();
    if (!q) return all;
    return all.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        c.aliases?.some((a) => a.toLowerCase().includes(q))
    );
  });

  const isDisabled = (cmd: CommandDefinition): string | undefined => {
    if (props.controller.agentAdapter.isRunning() && !cmd.canRunWhileBusy) {
      return "Agent busy";
    }
    if (cmd.isAvailable && !cmd.isAvailable(props.controller)) {
      return cmd.unavailableReason?.(props.controller) || "Unavailable";
    }
    return undefined;
  };

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
      return;
    }
    const list = actions();
    if (key.name === "up") {
      setSelectedIndex((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
      return;
    }
    if (key.name === "down") {
      setSelectedIndex((i) => (list.length ? (i + 1) % list.length : 0));
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      const cmd = list[selectedIndex()];
      if (!cmd) return;
      const disabledReason = isDisabled(cmd);
      if (disabledReason) {
        props.controller.store.actions.addSystemMessage(
          `/${cmd.name} is unavailable: ${disabledReason}`
        );
        props.controller.closeOverlay();
        return;
      }
      props.controller.closeOverlay();
      void props.controller.commandExecutor.executeDefinition(props.controller, cmd);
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
        <text fg={props.theme.accent}>Command Palette</text>
        <text fg={props.theme.textMuted}>Esc to close</text>
      </box>
      <box border borderColor={props.theme.border} backgroundColor={props.theme.surface} paddingLeft={1}>
        <input
          focused
          placeholder="Search commands and actions..."
          value={query()}
          onInput={(val: string) => {
            setQuery(val);
            setSelectedIndex(0);
          }}
          textColor={props.theme.text}
          backgroundColor={props.theme.surface}
        />
      </box>
      <box flexDirection="column" maxHeight={12}>
        <Show
          when={actions().length > 0}
          fallback={<text fg={props.theme.textMuted}>No matching commands.</text>}
        >
          <For each={actions().slice(0, 10)}>
            {(cmd, idx) => {
              const selected = () => idx() === selectedIndex();
              const disabledReason = () => isDisabled(cmd);
              return (
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  backgroundColor={selected() ? props.theme.surface : props.theme.surfaceElevated}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <box flexDirection="row" gap={2}>
                    <text
                      fg={
                        disabledReason()
                          ? props.theme.textMuted
                          : selected()
                          ? props.theme.accent
                          : props.theme.text
                      }
                    >
                      {selected() ? "▸" : " "} /{cmd.name}
                    </text>
                    <text fg={props.theme.textMuted}>{cmd.description}</text>
                  </box>
                  <text fg={disabledReason() ? props.theme.warning : props.theme.textMuted}>
                    {disabledReason() || cmd.shortcut || cmd.category}
                  </text>
                </box>
              );
            }}
          </For>
        </Show>
      </box>
    </box>
  );
}
