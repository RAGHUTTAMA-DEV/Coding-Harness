import { createStore, produce } from "solid-js/store";
import {
  ConversationMessage,
  OverlayKind,
  PendingApproval,
  PendingConfirmation,
  RuntimeStatus,
  RuntimeUiEvent,
  ToolActivityItem
} from "../events/uiEvents";

export interface TokenUsageState {
  used: number;
  limit: number;
}

export interface AppState {
  activeOverlay: OverlayKind;
  activeSessionId: string;
  activeWorkspace: string;
  activeModel: string;
  activeAgentRole: string;
  executionMode: "sequential" | "parallel";
  toolCount: number;
  runtimeStatus: RuntimeStatus;
  messages: ConversationMessage[];
  toolActivities: ToolActivityItem[];
  composerDraft: string;
  composerMode: "prompt" | "shell";
  scrollPosition: number;
  theme: string;
  showToolDetails: boolean;
  pendingApproval: PendingApproval | null;
  pendingConfirmation: PendingConfirmation | null;
  tokenUsage: TokenUsageState;
  lastError: string | null;
  terminalTooSmall: boolean;
}

export interface InitialAppStateOptions {
  activeSessionId: string;
  activeWorkspace: string;
  activeModel: string;
  activeAgentRole?: string;
  executionMode?: "sequential" | "parallel";
  toolCount?: number;
  tokenLimit?: number;
  theme?: string;
}

export function createAppStore(options: InitialAppStateOptions) {
  const [state, setState] = createStore<AppState>({
    activeOverlay: "none",
    activeSessionId: options.activeSessionId,
    activeWorkspace: options.activeWorkspace,
    activeModel: options.activeModel,
    activeAgentRole: options.activeAgentRole || "Build",
    executionMode: options.executionMode || "parallel",
    toolCount: options.toolCount ?? 0,
    runtimeStatus: "Ready",
    messages: [],
    toolActivities: [],
    composerDraft: "",
    composerMode: "prompt",
    scrollPosition: 0,
    theme: options.theme || "dark",
    showToolDetails: false,
    pendingApproval: null,
    pendingConfirmation: null,
    tokenUsage: {
      used: 0,
      limit: options.tokenLimit ?? 8000
    },
    lastError: null,
    terminalTooSmall: false
  });

  let activeAssistantMsgId: string | null = null;
  let messageCounter = 0;

  const nextId = (prefix: string) => `${prefix}_${++messageCounter}`;

  const actions = {
    openOverlay(overlay: OverlayKind) {
      setState("activeOverlay", overlay);
    },

    closeOverlay() {
      // Preserve composerDraft when closing overlays
      setState("activeOverlay", "none");
    },

    setComposerDraft(draft: string) {
      setState("composerDraft", draft);
    },

    setComposerMode(mode: "prompt" | "shell") {
      setState("composerMode", mode);
    },

    setScrollPosition(pos: number) {
      setState("scrollPosition", Math.max(0, pos));
    },

    toggleToolDetails() {
      setState("showToolDetails", (prev) => !prev);
    },

    setTerminalTooSmall(tooSmall: boolean) {
      setState("terminalTooSmall", tooSmall);
    },

    setPendingApproval(pending: PendingApproval | null) {
      setState("pendingApproval", pending);
      if (pending) {
        setState("runtimeStatus", "Waiting for approval");
        setState("activeOverlay", "approval");
      } else if (state.activeOverlay === "approval") {
        setState("activeOverlay", "none");
      }
    },

    setPendingConfirmation(pending: PendingConfirmation | null) {
      setState("pendingConfirmation", pending);
      if (pending) {
        setState("activeOverlay", "confirm");
      } else if (state.activeOverlay === "confirm") {
        setState("activeOverlay", "none");
      }
    },

    addUserMessage(content: string) {
      setState(
        produce((draft) => {
          draft.messages.push({
            id: nextId("user"),
            role: "user",
            content,
            timestamp: new Date().toISOString()
          });
          draft.lastError = null;
        })
      );
    },

    addSystemMessage(content: string) {
      setState(
        produce((draft) => {
          draft.messages.push({
            id: nextId("sys"),
            role: "system",
            content,
            timestamp: new Date().toISOString()
          });
        })
      );
    },

    setSession(sessionId: string, messages: ConversationMessage[]) {
      setState(
        produce((draft) => {
          draft.activeSessionId = sessionId;
          draft.messages = messages;
          draft.toolActivities = [];
          draft.lastError = null;
          draft.scrollPosition = 0;
        })
      );
    },

    setActiveModel(modelLabel: string) {
      setState("activeModel", modelLabel);
    },

    setActiveAgentRole(roleName: string) {
      setState("activeAgentRole", roleName);
    },

    setExecutionMode(mode: "sequential" | "parallel") {
      setState("executionMode", mode);
    },

    applyRuntimeEvent(event: RuntimeUiEvent) {
      switch (event.type) {
        case "run.started": {
          activeAssistantMsgId = null;
          setState(
            produce((draft) => {
              draft.runtimeStatus = "Thinking";
              draft.lastError = null;
            })
          );
          break;
        }
        case "assistant.delta": {
          setState(
            produce((draft) => {
              draft.runtimeStatus = "Thinking";
              if (!activeAssistantMsgId) {
                activeAssistantMsgId = nextId("asst");
                draft.messages.push({
                  id: activeAssistantMsgId,
                  role: "assistant",
                  content: event.text,
                  timestamp: new Date().toISOString(),
                  streaming: true
                });
              } else {
                const msg = draft.messages.find((m) => m.id === activeAssistantMsgId);
                if (msg) {
                  msg.content += event.text;
                }
              }
            })
          );
          break;
        }
        case "tool.started": {
          // Next assistant text after tool calls starts a fresh assistant bubble
          activeAssistantMsgId = null;
          setState(
            produce((draft) => {
              draft.runtimeStatus = "Running tools";
              draft.toolActivities.push({
                callId: event.callId,
                runId: event.runId,
                name: event.name,
                summary: event.summary || event.name,
                state: "running",
                startedAt: Date.now(),
                filePath: event.filePath
              });
            })
          );
          break;
        }
        case "tool.completed": {
          setState(
            produce((draft) => {
              const item = draft.toolActivities.find((t) => t.callId === event.callId);
              if (item) {
                item.state = "succeeded";
                item.durationMs = event.durationMs;
                item.outputPreview = event.preview;
              }
              draft.runtimeStatus = "Thinking";
            })
          );
          break;
        }
        case "tool.failed": {
          setState(
            produce((draft) => {
              const item = draft.toolActivities.find((t) => t.callId === event.callId);
              if (item) {
                item.state = "failed";
                item.durationMs = event.durationMs;
                item.outputPreview = event.message;
              }
              draft.runtimeStatus = "Thinking";
            })
          );
          break;
        }
        case "tool.denied": {
          setState(
            produce((draft) => {
              const item = draft.toolActivities.find((t) => t.callId === event.callId);
              if (item) {
                item.state = "denied";
                item.durationMs = event.durationMs;
                item.outputPreview = event.message;
              }
              draft.runtimeStatus = "Thinking";
            })
          );
          break;
        }
        case "context.compacted": {
          setState(
            produce((draft) => {
              draft.messages.push({
                id: nextId("sys"),
                role: "system",
                content: event.summary
                  ? `Context compacted: ${event.summary}`
                  : "Context compacted.",
                timestamp: new Date().toISOString()
              });
            })
          );
          break;
        }
        case "run.interrupted": {
          activeAssistantMsgId = null;
          setState(
            produce((draft) => {
              draft.runtimeStatus = "Interrupted";
              for (const msg of draft.messages) {
                if (msg.streaming) msg.streaming = false;
              }
            })
          );
          break;
        }
        case "run.completed": {
          activeAssistantMsgId = null;
          setState(
            produce((draft) => {
              draft.runtimeStatus = "Ready";
              for (const msg of draft.messages) {
                if (msg.streaming) msg.streaming = false;
              }
              if (event.totalTokens !== undefined) {
                draft.tokenUsage.used = event.totalTokens;
              }
              if (event.tokenThreshold !== undefined) {
                draft.tokenUsage.limit = event.tokenThreshold;
              }
            })
          );
          break;
        }
        case "run.failed": {
          activeAssistantMsgId = null;
          setState(
            produce((draft) => {
              draft.runtimeStatus = "Error";
              draft.lastError = event.message;
              for (const msg of draft.messages) {
                if (msg.streaming) msg.streaming = false;
              }
              draft.messages.push({
                id: nextId("err"),
                role: "system",
                content: `Error: ${event.message}`,
                timestamp: new Date().toISOString()
              });
            })
          );
          break;
        }
      }
    }
  };

  return { state, actions };
}

export type AppStore = ReturnType<typeof createAppStore>;
