import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { onResize, useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { ApprovalCard } from "../components/ApprovalCard";
import { Composer } from "../components/Composer";
import { ConversationView } from "../components/ConversationView";
import { Header } from "../components/Header";
import { SlashSuggestions } from "../components/SlashSuggestions";
import { StatusBar } from "../components/StatusBar";
import { AgentPicker } from "../overlays/AgentPicker";
import { CommandPalette } from "../overlays/CommandPalette";
import { ConfirmDialog } from "../overlays/ConfirmDialog";
import { HelpDialog } from "../overlays/HelpDialog";
import { ModelPicker } from "../overlays/ModelPicker";
import { SessionPicker } from "../overlays/SessionPicker";
import { StatusDialog } from "../overlays/StatusDialog";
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

  const slashQuery = createMemo(() => {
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

  createEffect(() => {
    // Reset dismissed state when `/` prefix is removed
    if (!state.composerDraft.startsWith("/")) {
      setSlashDismissed(false);
    }
    // Keep selection index in bounds as results filter
    const len = slashMatches().length;
    if (len === 0) {
      setSlashSelectedIndex(0);
    } else if (slashSelectedIndex() >= len) {
      setSlashSelectedIndex(0);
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

    if (key.name === "escape") {
      if (state.activeOverlay !== "none") {
        props.controller.closeOverlay();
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
            actions.setComposerDraft(value);
          }}
          onSubmit={handleComposerSubmit}
        />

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
