import { For, Show, createSignal, onMount } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { SessionStore } from "../../session/sessionStore";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface SessionPickerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function SessionPicker(props: SessionPickerProps) {
  const [sessions, setSessions] = createSignal<Array<{ id: string; date: Date }>>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [selectedIndex, setSelectedIndex] = createSignal(0);

  onMount(async () => {
    try {
      const list = await SessionStore.listSessions();
      setSessions(list);
    } catch (err: any) {
      setError(err?.message || "Failed to list sessions");
    } finally {
      setLoading(false);
    }
  });

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
      return;
    }
    const list = sessions();
    if (key.name === "up") {
      setSelectedIndex((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
      return;
    }
    if (key.name === "down") {
      setSelectedIndex((i) => (list.length ? (i + 1) % list.length : 0));
      return;
    }
    if (key.name === "n") {
      props.controller.closeOverlay();
      props.controller.startNewSession();
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      const target = list[selectedIndex()];
      if (!target) return;
      props.controller.closeOverlay();
      void props.controller.switchSession(target.id);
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
        <text fg={props.theme.accent}>Sessions</text>
        <text fg={props.theme.textMuted}>Enter resume · N new · Esc close</text>
      </box>
      <Show when={loading()}>
        <text fg={props.theme.textMuted}>Loading sessions...</text>
      </Show>
      <Show when={error()}>
        <text fg={props.theme.error}>{error()}</text>
      </Show>
      <Show when={!loading() && !error()}>
        <Show
          when={sessions().length > 0}
          fallback={<text fg={props.theme.textMuted}>No saved sessions. Press N to start one.</text>}
        >
          <box flexDirection="column" maxHeight={12}>
            <For each={sessions().slice(0, 12)}>
              {(sess, idx) => {
                const selected = () => idx() === selectedIndex();
                const isActive = () => sess.id === props.controller.store.state.activeSessionId;
                return (
                  <box
                    flexDirection="row"
                    justifyContent="space-between"
                    backgroundColor={selected() ? props.theme.surface : props.theme.surfaceElevated}
                    paddingLeft={1}
                    paddingRight={1}
                  >
                    <text fg={selected() ? props.theme.accent : props.theme.text}>
                      {selected() ? "▸" : " "} {sess.id} {isActive() ? "(active)" : ""}
                    </text>
                    <text fg={props.theme.textMuted}>{sess.date.toLocaleString()}</text>
                  </box>
                );
              }}
            </For>
          </box>
        </Show>
      </Show>
    </box>
  );
}
