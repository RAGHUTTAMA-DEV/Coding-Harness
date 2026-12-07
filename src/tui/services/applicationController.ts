import { InteractiveRuntimeContext, ModelChoice, saveActiveModelChoice } from "../../cli/bootstrap";
import { ApprovalRequest } from "../../guardrails/types";
import { CommandExecutor } from "../commands/executor";
import { CommandRegistry } from "../commands/registry";
import { createCoreCommands } from "../commands/definitions/coreCommands";
import { ConversationMessage, OverlayKind, PendingConfirmation } from "../events/uiEvents";
import { AppStore } from "../state/appStore";
import { AgentAdapter } from "./agentAdapter";
import { AgentService } from "./agentService";
import { ModelService } from "./modelService";
import { SessionService } from "./sessionService";

export class ApplicationController {
  public readonly agentAdapter: AgentAdapter;
  public readonly sessionService: SessionService;
  public readonly modelService: ModelService;
  public readonly agentService: AgentService;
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
    this.sessionService = new SessionService();
    this.modelService = new ModelService(runtime.providerRegistry, runtime.availableModels);
    this.agentService = new AgentService();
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
      const currentHistory = this.agentAdapter.getHistory();
      if (currentHistory.length > 0 && previousId) {
        await this.sessionService.saveSession(previousId, currentHistory);
      }

      const loaded = await this.sessionService.loadSession(sessionId);
      if (!loaded.ok) {
        this.store.actions.addSystemMessage(
          `Failed to load session "${sessionId}": ${loaded.error} (retained "${previousId}").`
        );
        return false;
      }

      this.agentAdapter.setHistory(loaded.messages);
      const uiMessages: ConversationMessage[] = loaded.messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m, idx) => ({
          id: `resumed_${idx}_${Date.now()}`,
          role: m.role === "user" ? "user" : "assistant",
          content: m.content || "",
          timestamp: new Date().toISOString()
        }));

      this.store.actions.setSession(sessionId, uiMessages);
      this.store.actions.addSystemMessage(
        loaded.isEmpty
          ? `Switched to empty session "${sessionId}".`
          : `Resumed session "${sessionId}" (${loaded.messages.length} messages${loaded.hasBranches ? ", branched" : ""}).`
      );
      return true;
    } catch (err: any) {
      this.store.actions.addSystemMessage(
        `Failed to switch to session "${sessionId}": ${err?.message || String(err)} (retained "${previousId}").`
      );
      return false;
    }
  }

  public async deleteSessionWithConfirmation(sessionId: string): Promise<boolean> {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot delete a session while agent is running.");
      return false;
    }

    const confirmed = await this.requestConfirmation({
      title: "Delete Session",
      message: `Permanently delete session "${sessionId}" from disk?`,
      confirmLabel: "Delete",
      cancelLabel: "Cancel"
    });
    if (!confirmed) {
      return false;
    }

    await this.sessionService.deleteSession(sessionId);
    if (this.store.state.activeSessionId === sessionId) {
      this.startNewSession();
    } else {
      this.store.actions.addSystemMessage(`Deleted session "${sessionId}".`);
    }
    return true;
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

  public switchAgentRole(roleId: string): boolean {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot switch agent role while agent is running.");
      return false;
    }
    try {
      const role = this.agentService.applyRole(this.runtime.agent, roleId);
      this.store.actions.setActiveAgentRole(role.name);
      this.store.actions.addSystemMessage(
        `Switched active role to ${role.name} (${role.capabilities}).`
      );
      return true;
    } catch (err: any) {
      this.store.actions.addSystemMessage(err?.message || String(err));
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
