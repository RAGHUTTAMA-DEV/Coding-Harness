import { For, Show, createMemo, createSignal, onMount } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { ModelEntry, ProviderHealthStatus } from "../services/modelService";
import { ThemeTokens } from "../theme/tokens";

export interface ModelPickerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function ModelPicker(props: ModelPickerProps) {
  const allEntries = createMemo(() => props.controller.modelService.listModels());
  const [query, setQuery] = createSignal("");
  const [healthMap, setHealthMap] = createSignal<Record<string, ProviderHealthStatus>>({});

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    const list = allEntries();
    if (!q) return list;
    return list.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        m.model.toLowerCase().includes(q)
    );
  });

  const initialIdx = Math.max(
    0,
    allEntries().findIndex((m) => m.label === props.controller.store.state.activeModel)
  );
  const [selectedIndex, setSelectedIndex] = createSignal(initialIdx);

  onMount(() => {
    const providers = Array.from(new Set(allEntries().map((m) => m.provider)));
    for (const provider of providers) {
      setHealthMap((prev) => ({ ...prev, [provider]: "checking" }));
      void props.controller.modelService.checkProviderHealth(provider).then((status) => {
        setHealthMap((prev) => ({ ...prev, [provider]: status }));
      });
    }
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
    if (key.name === "return" || key.name === "enter") {
      const entry = list[selectedIndex()];
      if (!entry) return;
      if (!entry.configured && entry.missingCredentialEnv) {
        props.controller.store.actions.addSystemMessage(
          `Cannot switch to ${entry.label}: missing credential environment variable ${entry.missingCredentialEnv}.`
        );
        props.controller.closeOverlay();
        return;
      }
      props.controller.closeOverlay();
      void props.controller.switchModel(entry.choice);
    }
  });

  const formatCaps = (entry: ModelEntry) => {
    const caps: string[] = [];
    if (entry.capabilities.toolCalling) caps.push("tools");
    if (entry.capabilities.streaming) caps.push("stream");
    if (entry.capabilities.vision) caps.push("vision");
    caps.push(`${Math.round(entry.capabilities.contextWindow / 1000)}k ctx`);
    return caps.join(" · ");
  };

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
      <box
        border
        borderColor={props.theme.border}
        backgroundColor={props.theme.surface}
        paddingLeft={1}
      >
        <input
          focused
          placeholder="Filter models or providers..."
          value={query()}
          onInput={(val: string) => {
            setQuery(val);
            setSelectedIndex(0);
          }}
          textColor={props.theme.text}
          backgroundColor={props.theme.surface}
        />
      </box>
      <box flexDirection="column" maxHeight={14}>
        <Show
          when={filtered().length > 0}
          fallback={<text fg={props.theme.textMuted}>No models match your filter.</text>}
        >
          <For each={filtered().slice(0, 12)}>
            {(entry, idx) => {
              const selected = () => idx() === selectedIndex();
              const isCurrent = () => entry.label === props.controller.store.state.activeModel;
              const health = () => healthMap()[entry.provider] || "unknown";
              const statusLabel = () => {
                if (!entry.configured && entry.missingCredentialEnv) {
                  return `missing ${entry.missingCredentialEnv}`;
                }
                if (isCurrent()) return `active · ${health()}`;
                return `${health()} · ${formatCaps(entry)}`;
              };
              return (
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  backgroundColor={selected() ? props.theme.surface : props.theme.surfaceElevated}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <text
                    fg={
                      !entry.configured
                        ? props.theme.textMuted
                        : selected()
                        ? props.theme.accent
                        : props.theme.text
                    }
                  >
                    {selected() ? "▸" : " "} {entry.label}
                  </text>
                  <text
                    fg={
                      !entry.configured
                        ? props.theme.warning
                        : isCurrent()
                        ? props.theme.success
                        : props.theme.textMuted
                    }
                  >
                    {statusLabel()}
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
