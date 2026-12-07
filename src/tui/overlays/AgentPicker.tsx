import { For, createSignal } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface AgentPickerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function AgentPicker(props: AgentPickerProps) {
  const roles = () => props.controller.agentService.listPrimaryRoles();
  const initialIdx = Math.max(
    0,
    roles().findIndex((r) => r.name === props.controller.store.state.activeAgentRole)
  );
  const [selectedIndex, setSelectedIndex] = createSignal(initialIdx);

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
      return;
    }
    const list = roles();
    if (key.name === "up") {
      setSelectedIndex((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
      return;
    }
    if (key.name === "down") {
      setSelectedIndex((i) => (list.length ? (i + 1) % list.length : 0));
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      const role = list[selectedIndex()];
      if (!role) return;
      props.controller.closeOverlay();
      props.controller.switchAgentRole(role.id);
    }
  });

  return (
    <box
      position="absolute"
      top={3}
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
        <text fg={props.theme.accent}>Select Primary Agent Role</text>
        <text fg={props.theme.textMuted}>Enter select · Esc close</text>
      </box>
      <box flexDirection="column">
        <For each={roles()}>
          {(role, idx) => {
            const selected = () => idx() === selectedIndex();
            const isCurrent = () => role.name === props.controller.store.state.activeAgentRole;
            return (
              <box
                flexDirection="row"
                justifyContent="space-between"
                backgroundColor={selected() ? props.theme.surface : props.theme.surfaceElevated}
                paddingLeft={1}
                paddingRight={1}
              >
                <box flexDirection="row" gap={2}>
                  <text fg={selected() ? props.theme.accent : props.theme.text}>
                    {selected() ? "▸" : " "} {role.name}
                  </text>
                  <text fg={props.theme.textMuted}>{role.description}</text>
                </box>
                <text fg={isCurrent() ? props.theme.success : props.theme.textMuted}>
                  {isCurrent() ? "active" : role.capabilities}
                </text>
              </box>
            );
          }}
        </For>
      </box>
      <text fg={props.theme.textMuted}>
        Delegated worker: dispatch_subagent (invoked automatically by Build/Plan for read-only research)
      </text>
    </box>
  );
}
