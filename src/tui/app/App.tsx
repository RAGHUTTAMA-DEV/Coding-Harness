import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { onResize, useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { ApprovalCard } from "../components/ApprovalCard";
import { Composer } from "../components/Composer";
import { ConversationView } from "../components/ConversationView";
import { Header } from "../components/Header";
import { MentionSuggestions } from "../components/MentionSuggestions";
import { Sidebar } from "../components/Sidebar";
import { SlashSuggestions } from "../components/SlashSuggestions";
import { StatusBar } from "../components/StatusBar";
import { TabBar } from "../components/TabBar";
import { AgentPicker } from "../overlays/AgentPicker";
import { CommandPalette } from "../overlays/CommandPalette";
import { ConfirmDialog } from "../overlays/ConfirmDialog";
import { DebugDialog } from "../overlays/DebugDialog";
import { DiffViewer } from "../overlays/DiffViewer";
import { HelpDialog } from "../overlays/HelpDialog";
import { McpManager } from "../overlays/McpManager";
import { ModelPicker } from "../overlays/ModelPicker";
import { SessionPicker } from "../overlays/SessionPicker";
import { StatusDialog } from "../overlays/StatusDialog";
import { ThemePicker } from "../overlays/ThemePicker";
import { ApplicationController } from "../services/applicationController";
import { resolveTheme } from "../theme";

export interface AppProps {
  controller: ApplicationController;
}

const MIN_TERMINAL_WIDTH = 40;
const MIN_TERMINAL_HEIGHT = 12;

export function App(props: AppProps) {
  const { state, actions } = props.controller.store;
  const theme = createMemo(() => resolveTheme(state.theme));
  const dimensions = useTerminalDimensions();

  const [slashSelectedIndex, setSlashSelectedIndex] = createSignal(0);
  const [slashDismissed, setSlashDismissed] = createSignal(false);
  const [argSelectedIndex, setArgSelectedIndex] = createSignal(0);
  const [argDismissed, setArgDismissed] = createSignal(false);
  const [mentionSelectedIndex, setMentionSelectedIndex] = createSignal(0);
  const [mentionDismissed, setMentionDismissed] = createSignal(false);

  const slashQuery = createMemo(() => {
    if (state.composerMode === "shell") return null;
    const draft = state.composerDraft;
    if (!draft.startsWith("/") || /\s/.test(draft)) {
      return null;
    }
    return draft.slice(1);
  });

  const slashMatches = createMemo(() => {
    const q = slashQuery();
    if (q === null || slashDismissed() || state.activeOverlay !== "none") {
      return [];
    }
    return props.controller.commandRegistry.search(q);
  });

  const mentionToken = createMemo(() => {
    if (state.composerMode === "shell" || state.activeOverlay !== "none") return null;
    const match = state.composerDraft.match(/(?:^|\s)@([a-zA-Z0-9_.\-/\\]*)$/);
    if (!match) return null;
    return match[1];
  });

  const mentionMatches = createMemo(() => {
    const q = mentionToken();
    if (q === null || mentionDismissed()) return [];
    return props.controller.workspaceService.searchFiles(q, 8);
  });

  const argContext = createMemo(() => {
    if (state.composerMode === "shell" || state.activeOverlay !== "none") return null;
    const draft = state.composerDraft;
    if (!draft.startsWith("/")) return null;
    const spaceIdx = draft.search(/\s/);
    if (spaceIdx === -1) return null;

    const cmdToken = draft.slice(1, spaceIdx).toLowerCase();
    const def = props.controller.commandRegistry.resolve(cmdToken);
    if (!def || !def.getArgumentSuggestions) return null;

    const rest = draft.slice(spaceIdx + 1);
    const trailingSpace = /\s$/.test(rest);
    const parts = rest.trim() ? rest.trim().split(/\s+/) : [];
    const argsSoFar = trailingSpace ? parts : parts.slice(0, -1);
    const currentArg = trailingSpace ? "" : parts[parts.length - 1] || "";

    return { def, cmdToken, argsSoFar, currentArg };
  });

  const argMatches = createMemo(() => {
    const ctx = argContext();
    if (!ctx || argDismissed()) return [];
    return ctx.def.getArgumentSuggestions!(props.controller, ctx.currentArg, ctx.argsSoFar);
  });

  createEffect(() => {
    // Reset dismissed state when `/` prefix is removed
    if (!state.composerDraft.startsWith("/")) {
      setSlashDismissed(false);
    }
    const len = slashMatches().length;
    if (len === 0 || slashSelectedIndex() >= len) {
      setSlashSelectedIndex(0);
    }
  });

  createEffect(() => {
    if (mentionToken() === null) {
      setMentionDismissed(false);
    }
    const len = mentionMatches().length;
    if (len === 0 || mentionSelectedIndex() >= len) {
      setMentionSelectedIndex(0);
    }
  });

  createEffect(() => {
    if (argContext() === null) {
      setArgDismissed(false);
    }
    const len = argMatches().length;
    if (len === 0 || argSelectedIndex() >= len) {
      setArgSelectedIndex(0);
    }
  });

  const checkDimensions = (width: number, height: number) => {
    actions.setTerminalTooSmall(width < MIN_TERMINAL_WIDTH || height < MIN_TERMINAL_HEIGHT);
  };

  createEffect(() => {
    const dims = dimensions();
    checkDimensions(dims.width, dims.height);
  });

  onResize((width, height) => {
    checkDimensions(width, height);
  });

  useKeyboard((key) => {
    // Handle active approval overlay first
    if (state.activeOverlay === "approval" && state.pendingApproval) {
      if (key.name === "y") {
        props.controller.resolvePendingApproval(true);
        return;
      }
      if (key.name === "n" || key.name === "escape") {
        props.controller.resolvePendingApproval(false);
        return;
      }
      return;
    }

    // Handle active confirmation dialog
    if (state.activeOverlay === "confirm" && state.pendingConfirmation) {
      if (key.name === "y") {
        props.controller.resolvePendingConfirmation(true);
        return;
      }
      if (key.name === "n" || key.name === "escape") {
        props.controller.resolvePendingConfirmation(false);
        return;
      }
      return;
    }

    // Global Ctrl+P for Command Palette
    if (key.ctrl && key.name === "p") {
      if (state.activeOverlay === "palette") {
        props.controller.closeOverlay();
      } else if (state.activeOverlay === "none") {
        props.controller.openOverlay("palette");
      }
      return;
    }

    // Slash suggestion navigation when composer is active
    const suggestions = slashMatches();
    if (state.activeOverlay === "none" && suggestions.length > 0) {
      if (key.name === "up") {
        setSlashSelectedIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (key.name === "down") {
        setSlashSelectedIndex((i) => (i + 1) % suggestions.length);
        return;
      }
      if (key.name === "tab") {
        const chosen = suggestions[slashSelectedIndex()];
        if (chosen) {
          actions.setComposerDraft(`/${chosen.name} `);
        }
        return;
      }
      if (key.name === "escape") {
        setSlashDismissed(true);
        return;
      }
    }

    // Mention suggestion navigation
    const mentions = mentionMatches();
    if (state.activeOverlay === "none" && mentions.length > 0) {
      if (key.name === "up") {
        setMentionSelectedIndex((i) => (i - 1 + mentions.length) % mentions.length);
        return;
      }
      if (key.name === "down") {
        setMentionSelectedIndex((i) => (i + 1) % mentions.length);
        return;
      }
      if (key.name === "tab") {
        const chosen = mentions[mentionSelectedIndex()];
        if (chosen) {
          const updated = state.composerDraft.replace(
            /@([a-zA-Z0-9_.\-/\\]*)$/,
            `@${chosen} `
          );
          actions.setComposerDraft(updated);
        }
        return;
      }
      if (key.name === "escape") {
        setMentionDismissed(true);
        return;
      }
    }

    // Command argument suggestion navigation (e.g. /cd, /sessions, /mode, /snapshot, /theme, /tab)
    const argList = argMatches();
    const aCtx = argContext();
    if (state.activeOverlay === "none" && argList.length > 0 && aCtx) {
      if (key.name === "up") {
        setArgSelectedIndex((i) => (i - 1 + argList.length) % argList.length);
        return;
      }
      if (key.name === "down") {
        setArgSelectedIndex((i) => (i + 1) % argList.length);
        return;
      }
      if (key.name === "tab") {
        const chosen = argList[argSelectedIndex()];
        if (chosen) {
          const prefixArgs = aCtx.argsSoFar.length ? `${aCtx.argsSoFar.join(" ")} ` : "";
          const suffix = chosen.drillable ? "" : " ";
          actions.setComposerDraft(`/${aCtx.cmdToken} ${prefixArgs}${chosen.value}${suffix}`);
        }
        return;
      }
      if (key.name === "escape") {
        setArgDismissed(true);
        return;
      }
    }

    // Safe single-line input history navigation (never steal arrows in multiline mode)
    if (
      state.activeOverlay === "none" &&
      suggestions.length === 0 &&
      mentions.length === 0 &&
      argList.length === 0 &&
      !state.composerDraft.includes("\n")
    ) {
      if (key.name === "up") {
        props.controller.navigateHistory("prev");
        return;
      }
      if (key.name === "down") {
        props.controller.navigateHistory("next");
        return;
      }
    }

    if (key.name === "escape") {
      if (state.activeOverlay !== "none") {
        props.controller.closeOverlay();
      } else if (state.composerMode === "shell") {
        actions.setComposerMode("prompt");
      } else if (props.controller.agentAdapter.isRunning()) {
        props.controller.interruptRun();
      }
      return;
    }

    if (key.ctrl && key.name === "c") {
      if (props.controller.agentAdapter.isRunning()) {
        props.controller.interruptRun();
      } else {
        props.controller.exit();
      }
    }
  });

  const handleComposerSubmit = (value: string) => {
    const argList = argMatches();
    const aCtx = argContext();
    if (argList.length > 0 && aCtx) {
      const chosen = argList[argSelectedIndex()];
      if (chosen) {
        const prefixArgs = aCtx.argsSoFar.length ? `${aCtx.argsSoFar.join(" ")} ` : "";
        void props.controller.submitPrompt(`/${aCtx.cmdToken} ${prefixArgs}${chosen.value}`);
        return;
      }
    }

    const mentions = mentionMatches();
    if (mentions.length > 0) {
      const chosen = mentions[mentionSelectedIndex()];
      if (chosen) {
        const updated = value.replace(/@([a-zA-Z0-9_.\-/\\]*)$/, `@${chosen} `);
        actions.setComposerDraft(updated);
        return;
      }
    }

    const suggestions = slashMatches();
    if (suggestions.length > 0 && value.startsWith("/") && !/\s/.test(value.trim())) {
      const typed = value.trim().slice(1).toLowerCase();
      const exact = props.controller.commandRegistry.resolve(typed);
      if (!exact) {
        const chosen = suggestions[slashSelectedIndex()];
        if (chosen) {
          void props.controller.submitPrompt(`/${chosen.name}`);
          return;
        }
      }
    }
    void props.controller.submitPrompt(value);
  };

  const isBusy = () =>
    state.runtimeStatus === "Thinking" ||
    state.runtimeStatus === "Running tools" ||
    state.runtimeStatus === "Waiting for approval";

  const showSidebar = () =>
    state.sidebarVisible && (dimensions()?.width || 0) >= 110;

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={theme().background}
    >
      <Show
        when={!state.terminalTooSmall}
        fallback={
          <box
            flexGrow={1}
            justifyContent="center"
            alignItems="center"
            flexDirection="column"
            padding={1}
          >
            <text fg={theme().warning}>Terminal too small</text>
            <text fg={theme().textMuted}>
              Resize to at least {MIN_TERMINAL_WIDTH}x{MIN_TERMINAL_HEIGHT} to continue.
            </text>
          </box>
        }
      >
        <Header
          workspace={state.activeWorkspace}
          status={state.runtimeStatus}
          theme={theme()}
        />

        <TabBar
          tabs={state.tabs}
          activeTabId={state.activeTabId}
          theme={theme()}
        />

        <box flexDirection="row" flexGrow={1} width="100%">
          <box flexDirection="column" flexGrow={1}>
            <ConversationView
              messages={state.messages}
              toolActivities={state.toolActivities}
              workspace={state.activeWorkspace}
              model={state.activeModel}
              role={state.activeAgentRole}
              toolCount={state.toolCount}
              showToolDetails={state.showToolDetails}
              theme={theme()}
            />

            <SlashSuggestions
              commands={slashMatches()}
              selectedIndex={slashSelectedIndex()}
              theme={theme()}
            />

            <MentionSuggestions
              files={mentionMatches()}
              selectedIndex={mentionSelectedIndex()}
              theme={theme()}
            />

            <Show when={argMatches().length > 0}>
              <box flexDirection="column" width="100%" paddingLeft={1} paddingRight={1}>
                <box
                  flexDirection="column"
                  border
                  borderColor={theme().border}
                  backgroundColor={theme().surfaceElevated}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <scrollbox
                    height={Math.min(10, argMatches().length)}
                    width="100%"
                  >
                    <For each={argMatches()}>
                      {(item, idx) => {
                        const isSel = () => idx() === argSelectedIndex();
                        return (
                          <box
                            flexDirection="row"
                            justifyContent="space-between"
                            backgroundColor={isSel() ? theme().accent : theme().surfaceElevated}
                            paddingLeft={1}
                            paddingRight={1}
                          >
                            <text fg={isSel() ? theme().background : theme().text}>
                              {item.value}
                            </text>
                            <Show when={item.description}>
                              <text fg={isSel() ? theme().background : theme().textMuted}>
                                {item.description}
                              </text>
                            </Show>
                          </box>
                        );
                      }}
                    </For>
                  </scrollbox>
                  <text fg={theme().textMuted}>
                    Up/Down navigate · Tab complete · Enter run · Esc dismiss
                  </text>
                </box>
              </box>
            </Show>

            <Composer
              draft={state.composerDraft}
              focused={state.activeOverlay === "none"}
              isBusy={isBusy()}
              role={state.activeAgentRole}
              model={state.activeModel}
              mode={state.composerMode}
              theme={theme()}
              onDraftChange={(value) => {
                setSlashDismissed(false);
                setMentionDismissed(false);
                setArgDismissed(false);
                if (state.composerMode === "prompt" && value === "!") {
                  actions.setComposerMode("shell");
                  actions.setComposerDraft("");
                  return;
                }
                actions.setComposerDraft(value);
              }}
              onSubmit={handleComposerSubmit}
            />
          </box>

          <Show when={showSidebar()}>
            <Sidebar
              tabs={state.tabs}
              activeTabId={state.activeTabId}
              filesChanged={props.controller.runtime.agent.getFilesChanged()}
              toolActivities={state.toolActivities}
              theme={theme()}
            />
          </Show>
        </box>

        <StatusBar
          workspace={state.activeWorkspace}
          sessionId={state.activeSessionId}
          toolCount={state.toolCount}
          tokenUsage={state.tokenUsage}
          status={state.runtimeStatus}
          theme={theme()}
        />

        <Show when={state.activeOverlay === "palette"}>
          <CommandPalette controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "help"}>
          <HelpDialog controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "sessions"}>
          <SessionPicker controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "models"}>
          <ModelPicker controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "agents"}>
          <AgentPicker controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "status"}>
          <StatusDialog controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "diff"}>
          <DiffViewer controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "mcp"}>
          <McpManager controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "theme"}>
          <ThemePicker controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "debug"}>
          <DebugDialog controller={props.controller} theme={theme()} />
        </Show>

        <Show when={state.activeOverlay === "confirm" && state.pendingConfirmation}>
          {(pending) => <ConfirmDialog pending={pending()} theme={theme()} />}
        </Show>

        <Show when={state.activeOverlay === "approval" && state.pendingApproval}>
          {(pending) => <ApprovalCard pending={pending()} theme={theme()} />}
        </Show>
      </Show>
    </box>
  );
}
