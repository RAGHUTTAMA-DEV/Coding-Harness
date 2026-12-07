import { For, Show, createMemo, createSignal, onMount } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { SessionSummary } from "../services/sessionService";
import { ThemeTokens } from "../theme/tokens";

export interface SessionPickerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function SessionPicker(props: SessionPickerProps) {
  const [sessions, setSessions] = createSignal<SessionSummary[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal("");
  const [scope, setScope] = createSignal<"current" | "all">("current");
  const [selectedIndex, setSelectedIndex] = createSignal(0);

  const loadList = async (targetScope: "current" | "all") => {
    setLoading(true);
    setError(null);
    try {
      const list = await props.controller.sessionService.listSessions(targetScope);
      setSessions(list);
      setSelectedIndex(0);
    } catch (err: any) {
      setError(err?.message || "Failed to list sessions");
    } finally {
      setLoading(false);
    }
  };

  onMount(() => {
    void loadList(scope());
  });

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    const list = sessions();
    if (!q) return list;
    return list.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q)
    );
  });

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
      return;
    }

    const list = filtered();
    if (key.name === "up") {
      setSelectedIndex((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
      return;
    }
    if (key.name === "down") {
      setSelectedIndex((i) => (list.length ? (i + 1) % list.length : 0));
      return;
    }
    if (key.name === "tab") {
      const next = scope() === "current" ? "all" : "current";
      setScope(next);
      void loadList(next);
      return;
    }
    if (key.ctrl && key.name === "n") {
      props.controller.closeOverlay();
      props.controller.startNewSession();
      return;
    }
    if (key.name === "delete" || (key.ctrl && key.name === "d")) {
      const target = list[selectedIndex()];
      if (!target) return;
      props.controller.closeOverlay();
      void props.controller.deleteSessionWithConfirmation(target.id);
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
        <text fg={props.theme.accent}>
          Sessions ({scope() === "current" ? "Current project" : "All projects"})
        </text>
        <text fg={props.theme.textMuted}>
          Enter resume · Ctrl+N new · Del delete · Tab scope · Esc close
        </text>
      </box>

      <box
        border
        borderColor={props.theme.border}
        backgroundColor={props.theme.surface}
        paddingLeft={1}
      >
        <input
          focused
          placeholder="Search sessions by title, ID, or path..."
          value={query()}
          onInput={(val: string) => {
            setQuery(val);
            setSelectedIndex(0);
          }}
          textColor={props.theme.text}
          backgroundColor={props.theme.surface}
        />
      </box>

      <Show when={loading()}>
        <text fg={props.theme.textMuted}>Loading sessions...</text>
      </Show>
      <Show when={error()}>
        <text fg={props.theme.error}>{error()}</text>
      </Show>
      <Show when={!loading() && !error()}>
        <Show
          when={filtered().length > 0}
          fallback={
            <text fg={props.theme.textMuted}>
              {sessions().length === 0
                ? "No saved sessions. Press Ctrl+N to start a new session."
                : "No sessions match your filter."}
            </text>
          }
        >
          <box flexDirection="column" maxHeight={12}>
            <For each={filtered().slice(0, 10)}>
              {(sess, idx) => {
                const selected = () => idx() === selectedIndex();
                const isActive = () => sess.id === props.controller.store.state.activeSessionId;
                const meta = () => {
                  const parts: string[] = [`${sess.messageCount} msgs`];
                  if (sess.hasBranches) parts.push("branched");
                  if (sess.corrupted) parts.push("corrupted");
                  if (isActive()) parts.push("active");
                  parts.push(sess.lastActivity.toLocaleDateString());
                  return parts.join(" · ");
                };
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
                          sess.corrupted
                            ? props.theme.error
                            : selected()
                            ? props.theme.accent
                            : props.theme.text
                        }
                      >
                        {selected() ? "▸" : " "} {sess.title}
                      </text>
                      <text fg={props.theme.textMuted}>{sess.shortId}</text>
                    </box>
                    <text fg={isActive() ? props.theme.success : props.theme.textMuted}>
                      {meta()}
                    </text>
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
