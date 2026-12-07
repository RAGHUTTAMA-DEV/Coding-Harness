import { For, Show, createSignal } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import { ApplicationController } from "../services/applicationController";
import { ThemeTokens } from "../theme/tokens";

export interface McpManagerProps {
  controller: ApplicationController;
  theme: ThemeTokens;
}

export function McpManager(props: McpManagerProps) {
  const [tick, setTick] = createSignal(0);
  const [selectedIndex, setSelectedIndex] = createSignal(0);
  const [actionMessage, setActionMessage] = createSignal<string | null>(null);

  const servers = () => {
    tick();
    return props.controller.runtime.mcpManager.getStatus();
  };

  const refresh = () => setTick((t) => t + 1);

  const runAction = async (fn: () => Promise<void>) => {
    try {
      await fn();
      props.controller.refreshToolCount();
    } catch (err: any) {
      setActionMessage(`Error: ${err?.message || String(err)}`);
    } finally {
      refresh();
    }
  };

  useKeyboard((key) => {
    if (key.name === "escape") {
      props.controller.closeOverlay();
      return;
    }

    const list = servers();
    if (key.name === "up") {
      setSelectedIndex((i) => (list.length ? (i - 1 + list.length) % list.length : 0));
      return;
    }
    if (key.name === "down") {
      setSelectedIndex((i) => (list.length ? (i + 1) % list.length : 0));
      return;
    }

    const target = list[selectedIndex()];
    if (!target) return;

    if (key.name === "c" || key.name === "return" || key.name === "enter") {
      void runAction(async () => {
        if (target.state === "CONNECTED") {
          await props.controller.runtime.mcpManager.disconnectServer(target.id);
          setActionMessage(`Disconnected '${target.id}'.`);
        } else {
          await props.controller.runtime.mcpManager.connectServer(target.id);
          const discovered = await props.controller.runtime.mcpManager.discoverTools(target.id);
          setActionMessage(`Connected '${target.id}' (${discovered.length} tools).`);
        }
      });
      return;
    }

    if (key.name === "r") {
      void runAction(async () => {
        const discovered = await props.controller.runtime.mcpManager.discoverTools(target.id);
        setActionMessage(`Refreshed '${target.id}' (${discovered.length} tools).`);
      });
      return;
    }

    if (key.name === "e") {
      const reg = props.controller.runtime.mcpRegistry;
      const cfg = reg.getServer(target.id);
      if (cfg) {
        const nextEnabled = Boolean(cfg.disabled);
        reg.setServerEnabled(target.id, nextEnabled);
        try {
          reg.saveToFile();
        } catch {
          // Config path may not be writable
        }
        setActionMessage(
          `${nextEnabled ? "Enabled" : "Disabled"} '${target.id}'.`
        );
        refresh();
      }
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
        <text fg={props.theme.accent}>MCP Server Manager</text>
        <text fg={props.theme.textMuted}>
          Enter/C connect · R refresh · E enable/disable · Esc close
        </text>
      </box>
      <Show
        when={servers().length > 0}
        fallback={<text fg={props.theme.textMuted}>No MCP servers configured in .mcp.json.</text>}
      >
        <box flexDirection="column" maxHeight={12}>
          <For each={servers()}>
            {(srv, idx) => {
              const selected = () => idx() === selectedIndex();
              const stateColor = () =>
                srv.state === "CONNECTED"
                  ? props.theme.success
                  : srv.state === "DISABLED"
                  ? props.theme.textMuted
                  : props.theme.warning;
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
                      {selected() ? "▸" : " "} {srv.id}
                    </text>
                    <text fg={props.theme.textMuted}>{srv.command}</text>
                  </box>
                  <text fg={stateColor()}>
                    {srv.state} · {srv.toolCount} tools
                  </text>
                </box>
              );
            }}
          </For>
        </box>
      </Show>
      <Show when={actionMessage()}>
        <text fg={props.theme.info}>{actionMessage()}</text>
      </Show>
    </box>
  );
}
