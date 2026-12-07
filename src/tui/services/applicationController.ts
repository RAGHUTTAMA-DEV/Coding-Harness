import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { InteractiveRuntimeContext, ModelChoice, saveActiveModelChoice } from "../../cli/bootstrap";
import { PathPolicy } from "../../guardrails/pathPolicy";
import { SecretScanner } from "../../guardrails/secretScanner";
import { ApprovalRequest } from "../../guardrails/types";
import { bashTool } from "../../tools/bash";
import { tools } from "../../tools";
import { CommandExecutor } from "../commands/executor";
import { CommandRegistry } from "../commands/registry";
import { createCoreCommands } from "../commands/definitions/coreCommands";
import { sanitizeTerminalText } from "../events/runtimeEventAdapter";
import { ConversationMessage, OverlayKind, PendingConfirmation } from "../events/uiEvents";
import { AppStore } from "../state/appStore";
import { AgentAdapter } from "./agentAdapter";
import { AgentService } from "./agentService";
import { openExternalEditor } from "./editorService";
import { ModelService } from "./modelService";
import { SessionService } from "./sessionService";
import { ThemePreference, saveUserSettings } from "./settingsService";
import { WorkspaceService } from "./workspaceService";

export class ApplicationController {
  public readonly agentAdapter: AgentAdapter;
  public readonly sessionService: SessionService;
  public readonly modelService: ModelService;
  public readonly agentService: AgentService;
  public workspaceService: WorkspaceService;
  public readonly commandRegistry: CommandRegistry;
  public readonly commandExecutor: CommandExecutor;
  private approvalCounter = 0;
  private shellCounter = 0;
  private inputHistory: string[] = [];
  private historyCursor = -1;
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
    this.workspaceService = new WorkspaceService(runtime.cwd);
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

    if (this.store.state.composerMode === "shell") {
      const cmdText = trimmed.startsWith("!") ? trimmed.slice(1).trim() : trimmed;
      this.store.actions.setComposerDraft("");
      this.store.actions.setComposerMode("prompt");
      if (cmdText) {
        this.recordHistory(`!${cmdText}`);
        await this.runShellCommand(cmdText);
      }
      return;
    }

    if (trimmed.startsWith("!")) {
      const cmdText = trimmed.slice(1).trim();
      this.store.actions.setComposerDraft("");
      if (cmdText) {
        this.recordHistory(trimmed);
        await this.runShellCommand(cmdText);
      }
      return;
    }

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

    this.recordHistory(trimmed);
    this.store.actions.setComposerDraft("");
    this.store.actions.addUserMessage(trimmed);

    const mentionRes = await this.workspaceService.resolveMentions(trimmed);
    if (mentionRes.errors.length > 0) {
      this.store.actions.addSystemMessage(mentionRes.errors.join("\n"));
    }

    try {
      await this.agentAdapter.runPrompt(mentionRes.prompt, this.store.state.activeSessionId);
    } catch {
      // Error already emitted via RuntimeUiEvent("run.failed")
    }
  }

  private recordHistory(entry: string): void {
    if (!entry) return;
    if (this.inputHistory[this.inputHistory.length - 1] !== entry) {
      this.inputHistory.push(entry);
    }
    this.historyCursor = -1;
  }

  public navigateHistory(direction: "prev" | "next"): void {
    if (this.inputHistory.length === 0) return;
    if (direction === "prev") {
      if (this.historyCursor === -1) {
        this.historyCursor = this.inputHistory.length - 1;
      } else if (this.historyCursor > 0) {
        this.historyCursor--;
      }
      this.store.actions.setComposerDraft(this.inputHistory[this.historyCursor]);
      return;
    }

    if (this.historyCursor === -1) return;
    if (this.historyCursor < this.inputHistory.length - 1) {
      this.historyCursor++;
      this.store.actions.setComposerDraft(this.inputHistory[this.historyCursor]);
    } else {
      this.historyCursor = -1;
      this.store.actions.setComposerDraft("");
    }
  }

  public async runShellCommand(command: string): Promise<boolean> {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot run shell command while agent is active.");
      return false;
    }

    const callId = `shell_${Date.now()}_${++this.shellCounter}`;
    const runId = `shell_run_${this.shellCounter}`;
    const startedAt = Date.now();

    this.store.actions.addUserMessage(`! ${command}`);
    this.store.actions.applyRuntimeEvent({
      type: "tool.started",
      runId,
      callId,
      name: "run_command",
      summary: sanitizeTerminalText(command, 80)
    });

    const approved = await this.runtime.policyEngine.checkPermission(
      "run_command",
      { command },
      {
        workspaceDir: this.runtime.cwd,
        autoConfirm: false,
        silent: true,
        onApprovalRequest: (req) => this.requestApproval(req)
      }
    );

    if (!approved) {
      this.store.actions.applyRuntimeEvent({
        type: "tool.denied",
        runId,
        callId,
        durationMs: Date.now() - startedAt,
        message: "Permission denied by policy or user."
      });
      this.store.actions.applyRuntimeEvent({ type: "run.completed", runId });
      return false;
    }

    try {
      const output = await bashTool.run({ command });
      const sanitized = sanitizeTerminalText(output, 400);
      const isFailure = output.startsWith("Command failed");
      if (isFailure) {
        this.store.actions.applyRuntimeEvent({
          type: "tool.failed",
          runId,
          callId,
          durationMs: Date.now() - startedAt,
          message: sanitized
        });
      } else {
        this.store.actions.applyRuntimeEvent({
          type: "tool.completed",
          runId,
          callId,
          durationMs: Date.now() - startedAt,
          preview: sanitized
        });
      }
      this.store.actions.applyRuntimeEvent({ type: "run.completed", runId });
      return !isFailure;
    } catch (err: any) {
      this.store.actions.applyRuntimeEvent({
        type: "tool.failed",
        runId,
        callId,
        durationMs: Date.now() - startedAt,
        message: sanitizeTerminalText(err?.message || String(err), 240)
      });
      this.store.actions.applyRuntimeEvent({ type: "run.completed", runId });
      return false;
    }
  }

  public openInExternalEditor(editorCommand?: string): boolean {
    const res = openExternalEditor(this.store.state.composerDraft, {
      editorCommand
    });
    if (res.ok) {
      this.store.actions.setComposerDraft(res.content);
      this.store.actions.addSystemMessage(`Updated draft from ${res.editor}.`);
      return true;
    }
    this.store.actions.addSystemMessage(
      `Editor failed (${res.error || "unknown error"}); draft preserved.`
    );
    return false;
  }

  public setTheme(theme: ThemePreference): void {
    this.store.actions.setTheme(theme);
    try {
      saveUserSettings({
        theme,
        showToolDetails: this.store.state.showToolDetails,
        sessionScope: "current"
      });
    } catch {
      // Ignore settings write errors
    }
    this.store.actions.addSystemMessage(`Theme set to ${theme}.`);
  }

  public async exportTranscript(targetRelPath?: string): Promise<string | null> {
    const fileName = targetRelPath?.trim() || `${this.store.state.activeSessionId}.md`;
    const policy = new PathPolicy();
    const check = await policy.evaluate(
      "write_file",
      { path: fileName },
      { workspaceDir: this.runtime.cwd }
    );
    if (check.decision === "DENY") {
      this.store.actions.addSystemMessage(`Export blocked: ${check.reason}`);
      return null;
    }

    const fullPath = path.resolve(this.runtime.cwd, fileName);
    const lines: string[] = [
      `# Coding-Harness Transcript (${this.store.state.activeSessionId})`,
      `Workspace: ${this.runtime.cwd}`,
      `Model: ${this.store.state.activeModel}`,
      ""
    ];
    for (const msg of this.store.state.messages) {
      const heading = msg.role === "user" ? "## You" : msg.role === "assistant" ? "## Harness" : "## System";
      lines.push(heading, "", SecretScanner.redact(msg.content), "");
    }
    fs.writeFileSync(fullPath, lines.join("\n"), "utf-8");
    this.store.actions.addSystemMessage(`Exported transcript to ${fileName}.`);
    return fullPath;
  }

  public refreshToolCount(): void {
    this.runtime.agent.refreshToolsAndSystemPrompt();
    this.store.actions.setToolCount(tools.length);
  }

  public createTab(): string | null {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot open a new tab while agent is active.");
      return null;
    }
    this.store.actions.syncActiveTabSnapshot(this.agentAdapter.getHistory());
    const tabNum = this.store.state.tabs.length + 1;
    const tabId = `tab_${Date.now()}_${tabNum}`;
    const sessionId = `session_${Date.now()}`;
    this.agentAdapter.clearHistory();
    this.store.actions.addTab({
      id: tabId,
      sessionId,
      title: `Session ${tabNum}`,
      messages: [],
      toolActivities: [],
      composerDraft: "",
      scrollPosition: 0,
      agentHistory: []
    });
    return tabId;
  }

  public switchTab(tabId: string): boolean {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot switch tabs while agent is active.");
      return false;
    }
    if (tabId === this.store.state.activeTabId) return true;
    const target = this.store.state.tabs.find((t) => t.id === tabId);
    if (!target) return false;

    this.store.actions.syncActiveTabSnapshot(this.agentAdapter.getHistory());
    this.store.actions.activateTab(tabId);
    this.agentAdapter.setHistory(target.agentHistory);
    return true;
  }

  public switchAdjacentTab(direction: "next" | "prev"): boolean {
    const tabs = this.store.state.tabs;
    if (tabs.length <= 1) return false;
    const idx = tabs.findIndex((t) => t.id === this.store.state.activeTabId);
    const nextIdx =
      direction === "next" ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
    return this.switchTab(tabs[nextIdx].id);
  }

  public closeCurrentTab(): boolean {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot close tab while agent is active.");
      return false;
    }
    if (this.store.state.tabs.length <= 1) {
      this.store.actions.addSystemMessage("Cannot close the last remaining tab.");
      return false;
    }
    this.store.actions.syncActiveTabSnapshot(this.agentAdapter.getHistory());
    const removed = this.store.actions.removeTab(this.store.state.activeTabId);
    if (!removed) return false;
    const activeTab = this.store.state.tabs.find((t) => t.id === this.store.state.activeTabId);
    if (activeTab) {
      this.agentAdapter.setHistory(activeTab.agentHistory);
    }
    return true;
  }

  public reopenLastClosedTab(): boolean {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot reopen tab while agent is active.");
      return false;
    }
    const closed = this.store.actions.popClosedTab();
    if (!closed) {
      this.store.actions.addSystemMessage("No recently closed tab to reopen.");
      return false;
    }
    this.store.actions.syncActiveTabSnapshot(this.agentAdapter.getHistory());
    this.store.actions.addTab(closed);
    this.agentAdapter.setHistory(closed.agentHistory);
    return true;
  }

  public changeDirectory(targetPath?: string): boolean {
    if (this.agentAdapter.isRunning()) {
      this.store.actions.addSystemMessage("Cannot change directory while agent is active.");
      return false;
    }

    const raw = (targetPath || "").trim();
    if (!raw) {
      this.store.actions.addSystemMessage(`Current workspace: ${this.runtime.cwd}`);
      return true;
    }

    const expanded = raw === "~" || raw.startsWith("~/") || raw.startsWith("~\\")
      ? path.join(os.homedir(), raw.slice(1))
      : raw;
    const resolved = path.resolve(this.runtime.cwd, expanded);

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      this.store.actions.addSystemMessage(`Directory does not exist: ${resolved}`);
      return false;
    }

    this.runtime.agent.setCwd(resolved);
    this.runtime.cwd = resolved;
    this.workspaceService = new WorkspaceService(resolved);
    this.store.actions.setWorkspace(resolved);
    const preview = this.workspaceService.listDirectoryPreview(resolved, 25);
    this.store.actions.addSystemMessage(
      `Changed workspace directory to ${resolved}\n${preview}`
    );
    return true;
  }

  public async askSideQuestion(question: string): Promise<string | null> {
    const q = question.trim();
    if (!q) {
      this.store.actions.addSystemMessage("Usage: /btw <question>");
      return null;
    }
    try {
      const client = this.runtime.agent.getClient();
      const history = this.agentAdapter.getHistory();
      const response = await client.chatStream(
        [...history, { role: "user", content: q }],
        [],
        () => {}
      );
      const answer = response.content || "(no response)";
      this.store.actions.addSystemMessage(`[btw] Q: ${q}\n${answer}`);
      return answer;
    } catch (err: any) {
      this.store.actions.addSystemMessage(`Side question failed: ${err?.message || String(err)}`);
      return null;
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
