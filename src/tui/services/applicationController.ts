import { InteractiveRuntimeContext, ModelChoice, saveActiveModelChoice } from "../../cli/bootstrap";
import { ApprovalRequest } from "../../guardrails/types";
import { SessionStore } from "../../session/sessionStore";
import { CommandExecutor } from "../commands/executor";
import { CommandRegistry } from "../commands/registry";
import { createCoreCommands } from "../commands/definitions/coreCommands";
import { ConversationMessage, OverlayKind, PendingConfirmation } from "../events/uiEvents";
import { AppStore } from "../state/appStore";
import { AgentAdapter } from "./agentAdapter";

export class ApplicationController {
  public readonly agentAdapter: AgentAdapter;
  public readonly commandRegistry: CommandRegistry;
  public readonly commandExecutor: CommandExecutor;
  private approvalCounter = 0;
  private onExitCallback?: () => void;

  constructor(
    public readonly runtime: InteractiveRuntimeContext,
    public readonly store: AppStore,
    onExit?: () => void
  ) {
    this.onExitCallback = onExit;
    this.agentAdapter = new AgentAdapter(runtime.agent, (event) => {
      this.store.actions.applyRuntimeEvent(event);
    });
    this.agentAdapter.setApprovalHandler((request) => this.requestApproval(request));

    this.commandRegistry = new CommandRegistry();
    this.commandRegistry.registerMany(createCoreCommands());
    this.commandExecutor = new CommandExecutor(this.commandRegistry);
  }

  public setExitHandler(onExit: () => void): void {
    this.onExitCallback = onExit;
  }

  public requestApproval(request: ApprovalRequest): Promise<boolean> {
    const requestId = `apr_${Date.now()}_${++this.approvalCounter}`;
    return new Promise<boolean>((resolve) => {
      this.store.actions.setPendingApproval({
        requestId,
        request,
        resolve: (approved: boolean) => {
          this.store.actions.setPendingApproval(null);
          resolve(approved);
        }
      });
    });
  }

  public resolvePendingApproval(approved: boolean): void {
    const pending = this.store.state.pendingApproval;
    if (!pending) return;
    pending.resolve(approved);
  }

  public requestConfirmation(
    options: Omit<PendingConfirmation, "resolve">
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.store.actions.setPendingConfirmation({
        ...options,
        resolve: (confirmed: boolean) => {
          this.store.actions.setPendingConfirmation(null);
          resolve(confirmed);
        }
      });
    });
  }

  public resolvePendingConfirmation(confirmed: boolean): void {
    const pending = this.store.state.pendingConfirmation;
    if (!pending) return;
    pending.resolve(confirmed);
  }

  public async submitPrompt(rawInput: string): Promise<void> {
    const trimmed = rawInput.trim();
    if (!trimmed) return;

    if (trimmed.startsWith("/")) {
      const result = await this.commandExecutor.tryExecuteInput(this, trimmed);
      // Preserve raw draft on syntax errors so the user can edit it
      if (result.executed || !result.error?.startsWith("Unclosed")) {
        this.store.actions.setComposerDraft("");
      }
      return;
    }

    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage(
        "Agent is currently running. Press Escape or Ctrl+C to interrupt before sending a new prompt."
      );
      return;
    }

    this.store.actions.setComposerDraft("");
    this.store.actions.addUserMessage(trimmed);

    try {
      await this.agentAdapter.runPrompt(trimmed, this.store.state.activeSessionId);
    } catch {
      // Error already emitted via RuntimeUiEvent("run.failed")
    }
  }

  public startNewSession(): string {
    const newId = `session_${Date.now()}`;
    this.agentAdapter.clearHistory();
    this.store.actions.setSession(newId, []);
    this.store.actions.addSystemMessage(`Started new session "${newId}".`);
    return newId;
  }

  public async switchSession(sessionId: string): Promise<boolean> {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot switch sessions while agent is running.");
      return false;
    }
    const previousId = this.store.state.activeSessionId;
    try {
      // Persist current session if it has messages
      const currentHistory = this.agentAdapter.getHistory();
      if (currentHistory.length > 0 && previousId) {
        await SessionStore.saveSession(previousId, currentHistory);
      }

      const loaded = await SessionStore.loadSession(sessionId);
      if (loaded.length === 0) {
        this.store.actions.addSystemMessage(
          `Session "${sessionId}" is empty or could not be loaded.`
        );
        return false;
      }

      this.agentAdapter.setHistory(loaded);
      const uiMessages: ConversationMessage[] = loaded
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m, idx) => ({
          id: `resumed_${idx}_${Date.now()}`,
          role: m.role === "user" ? "user" : "assistant",
          content: m.content || "",
          timestamp: new Date().toISOString()
        }));

      this.store.actions.setSession(sessionId, uiMessages);
      this.store.actions.addSystemMessage(
        `Resumed session "${sessionId}" (${loaded.length} messages).`
      );
      return true;
    } catch (err: any) {
      this.store.actions.addSystemMessage(
        `Failed to switch to session "${sessionId}": ${err?.message || String(err)}`
      );
      return false;
    }
  }

  public async switchModel(choice: ModelChoice): Promise<boolean> {
    try {
      const client = choice.buildClient();
      this.agentAdapter.setClient(client);
      this.runtime.activeModel = choice;
      this.store.actions.setActiveModel(choice.label);
      await saveActiveModelChoice(this.runtime.cwd, choice).catch(() => {});
      this.store.actions.addSystemMessage(`Switched active model to ${choice.label}.`);
      return true;
    } catch (err: any) {
      this.store.actions.addSystemMessage(
        `Failed to switch model to ${choice.label}: ${err?.message || String(err)}`
      );
      return false;
    }
  }

  public toggleExecutionMode(targetMode?: "sequential" | "parallel"): "sequential" | "parallel" {
    const current = this.agentAdapter.getToolExecutionMode();
    const next = targetMode ?? (current === "parallel" ? "sequential" : "parallel");
    this.agentAdapter.setToolExecutionMode(next);
    this.store.actions.setExecutionMode(next);
    this.store.actions.addSystemMessage(`Tool execution mode set to ${next}.`);
    return next;
  }

  public interruptRun(): void {
    if (this.agentAdapter.isRunning()) {
      this.agentAdapter.interrupt();
    }
  }

  public openOverlay(overlay: OverlayKind): void {
    this.store.actions.openOverlay(overlay);
  }

  public closeOverlay(): void {
    if (this.store.state.activeOverlay === "approval" && this.store.state.pendingApproval) {
      this.resolvePendingApproval(false);
      return;
    }
    if (this.store.state.activeOverlay === "confirm" && this.store.state.pendingConfirmation) {
      this.resolvePendingConfirmation(false);
      return;
    }
    this.store.actions.closeOverlay();
  }

  public exit(): void {
    if (this.store.state.pendingApproval) {
      this.resolvePendingApproval(false);
    }
    if (this.store.state.pendingConfirmation) {
      this.resolvePendingConfirmation(false);
    }
    if (this.onExitCallback) {
      this.onExitCallback();
    }
  }
}
