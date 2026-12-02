import * as readline from "readline";
import * as fs from "fs";
import * as path from "path";
import { ChatModelClient, Message, ToolCall } from "./client";
import { createAbortError, isAbortError } from "./providers/streamHelpers";
import { getToolByName, getToolDefinitions, setActiveClient, tools } from "./tools";
import { PermissionGate } from "./permissions/permissionGate";
import { ContextManager } from "./context/contextManager";
import { PolicyEngine } from "./guardrails/policyEngine";
import type { PermissionProfile } from "./guardrails/types";
import { McpManager } from "./mcp/manager";
import { Tool, ToolContext, SubAgentLifecycleEvent, FileReadState } from "./tools/types";
import { invalidateFileRead } from "./tools/fileState";
import { BackgroundJobManager } from "./runtime/backgroundJobs";
import { getDirtyGitPaths, isGitRepository } from "./tools/git";
import { getRepoIndexForWorkspace } from "./tools/repo";
import { SnapshotManager, SnapshotMetadata, CheckpointMetadata, CheckpointReason, RollbackResult } from "./snapshots";
import { setActiveSnapshotManager } from "./tools/checkpoint";
import {
  RecoveryEngine,
  FailureContext,
  RecoveryAction,
  RecoveryStrategyResult,
  LoopDetectionResult
} from "./recovery";
import {
  Verifier,
  TaskAnalyzer,
  TaskPlanner,
  VerificationConfig,
  VerificationResult,
  TaskAnalysis
} from "./verification";
import {
  BudgetManager,
  StallDetector,
  ExecutionBudgets,
  StallTimeouts
} from "./runtime";
import { SkillManager } from "./skills";
import { WorkspaceTracker } from "./utils/workspaceTracker";
import { scheduleToolExecutions, ScheduledToolItem } from "./runtime/toolScheduler";
import { EventBus } from "./observability";

export interface AgentEvents {
  onTextChunk?: (text: string) => void;
  onThinkingChunk?: (text: string) => void;
  onToolCall?: (toolCall: ToolCall) => void;
  onToolResult?: (toolCall: ToolCall, result: string) => void;
  onCompaction?: (summary: string) => void;
  onStaleReadInvalidated?: (filePath: string) => void;
  onRecoveryStarted?: (context: FailureContext, action: RecoveryAction) => void;
  onRecoveryCompleted?: (result: RecoveryStrategyResult) => void;
  onLoopDetected?: (result: LoopDetectionResult) => void;
  onVerificationCompleted?: (result: VerificationResult) => void;
  onVerificationFailed?: (result: VerificationResult) => void;
  onTaskAnalyzed?: (analysis: TaskAnalysis) => void;
  onSubAgentEvent?: (event: SubAgentLifecycleEvent) => void;
}

export class Agent {
  private client: ChatModelClient;
  private contextManager: ContextManager;
  private rl?: readline.Interface;
  private systemPrompt: string;
  public isInterrupted: boolean = false;
  public isRunning: boolean = false;
  private isSubAgent: boolean = false;
  private toolExecutionMode: "sequential" | "parallel";
  private headless: boolean = false;
  private autoConfirm: boolean = false;
  private maxIterations?: number;
  private cwd?: string;
  private filesChanged: Set<string> = new Set();
  private preExistingDirtyFiles: Set<string> = new Set();
  private readFiles: Map<string, FileReadState> = new Map();
  private backgroundJobManager: BackgroundJobManager = new BackgroundJobManager();
  private policyEngine?: PolicyEngine;
  private mcpManager?: McpManager;
  private snapshotManager: SnapshotManager;
  private autoSnapshot: boolean = false;
  private recoveryEngine: RecoveryEngine;
  private verifier?: Verifier;
  private taskAnalyzer: TaskAnalyzer;
  private enableVerification: boolean = true;
  private maxVerificationCycles: number = 4;
  private budgetManager?: BudgetManager;
  private stallDetector?: StallDetector;
  private shouldStop: boolean = false;
  private requestedStopReason?: string;
  private activeAbortController?: AbortController;
  private skillManager: SkillManager;
  private agentId: string;
  private parentAgentId?: string;
  private delegationDepth: number;
  private maxDelegationDepth: number;
  private allowedTools?: string[];
  private allowedPaths?: string[];
  private permissionProfile: PermissionProfile;
  private workspaceTracker: WorkspaceTracker;
  private eventBus?: EventBus;
  private lastRunIterations: number = 0;

  constructor(options: {
    client: ChatModelClient;
    rl?: readline.Interface;
    systemPrompt?: string;
    tokenThreshold?: number;
    isSubAgent?: boolean;
    toolExecutionMode?: "sequential" | "parallel";
    headless?: boolean;
    autoConfirm?: boolean;
    maxIterations?: number;
    cwd?: string;
    policyEngine?: PolicyEngine;
    mcpManager?: McpManager;
    snapshotManager?: SnapshotManager;
    autoSnapshot?: boolean;
    recoveryEngine?: RecoveryEngine;
    verifier?: Verifier;
    verificationConfig?: VerificationConfig;
    enableVerification?: boolean;
    maxVerificationCycles?: number;
    taskAnalyzer?: TaskAnalyzer;
    budgets?: ExecutionBudgets;
    stallTimeouts?: StallTimeouts;
    budgetManager?: BudgetManager;
    stallDetector?: StallDetector;
    skillManager?: SkillManager;
    agentId?: string;
    parentAgentId?: string;
    delegationDepth?: number;
    maxDelegationDepth?: number;
    allowedTools?: string[];
    allowedPaths?: string[];
    permissionProfile?: PermissionProfile;
    eventBus?: EventBus;
  }) {
    this.client = options.client;
    this.rl = options.rl;
    this.isSubAgent = options.isSubAgent || false;
    this.agentId = options.agentId || `agent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.parentAgentId = options.parentAgentId;
    this.delegationDepth = options.delegationDepth ?? 0;
    this.maxDelegationDepth = options.maxDelegationDepth ?? 2;
    this.allowedTools = options.allowedTools;
    this.allowedPaths = options.allowedPaths;
    this.permissionProfile = options.permissionProfile || (this.isSubAgent ? "read-only" : "workspace-write");
    this.eventBus = options.eventBus;
    this.toolExecutionMode = options.toolExecutionMode || "parallel";
    this.headless = options.headless || false;
    this.autoConfirm = options.autoConfirm || false;
    this.maxIterations = options.maxIterations;
    this.policyEngine = options.policyEngine;
    this.mcpManager = options.mcpManager;
    this.autoSnapshot = options.autoSnapshot || false;
    this.enableVerification =
      options.enableVerification ??
      (options.verificationConfig !== undefined || options.verifier !== undefined);
    this.maxVerificationCycles = options.maxVerificationCycles ?? 4;

    if (options.budgetManager) {
      this.budgetManager = options.budgetManager;
    } else if (options.budgets) {
      this.budgetManager = new BudgetManager({ budgets: options.budgets });
    }

    if (options.stallDetector) {
      this.stallDetector = options.stallDetector;
    } else if (options.stallTimeouts) {
      this.stallDetector = new StallDetector(options.stallTimeouts);
    }

    if (this.mcpManager) {
      this.mcpManager.registerToolsWithHarness();
    }

    if (options.cwd) {
      this.cwd = path.resolve(options.cwd);
    } else {
      this.cwd = process.cwd();
    }

    this.skillManager = options.skillManager || new SkillManager(this.cwd);
    this.workspaceTracker = new WorkspaceTracker(this.cwd);
    this.snapshotManager = options.snapshotManager || new SnapshotManager(this.cwd);

    this.recoveryEngine =
      options.recoveryEngine ||
      new RecoveryEngine({
        workspaceDir: this.cwd,
        snapshotManager: this.snapshotManager,
        headless: this.headless,
        rl: this.rl
      });

    this.taskAnalyzer = options.taskAnalyzer || new TaskAnalyzer({ workspaceDir: this.cwd });

    if (options.verifier) {
      this.verifier = options.verifier;
    } else if (options.verificationConfig) {
      this.verifier = new Verifier({ workspaceDir: this.cwd, config: options.verificationConfig });
    } else if (this.enableVerification) {
      this.verifier = new Verifier({ workspaceDir: this.cwd });
    }

    this.systemPrompt = options.systemPrompt || this.buildDefaultSystemPrompt();

    let projectMemory: string | null = null;
    try {
      const agentMdPath = path.resolve(this.cwd, "AGENT.md");
      if (fs.existsSync(agentMdPath)) {
        projectMemory = fs.readFileSync(agentMdPath, "utf-8");
      }
    } catch (e) {
    }

    this.contextManager = new ContextManager({
      client: this.client,
      systemPrompt: this.systemPrompt,
      projectMemory,
      tokenThreshold: options.tokenThreshold
    });
  }

  setClient(client: ChatModelClient) {
    this.client = client;
    this.contextManager.setClient(client);
  }

  getToolExecutionMode(): "sequential" | "parallel" {
    return this.toolExecutionMode;
  }

  setToolExecutionMode(mode: "sequential" | "parallel") {
    this.toolExecutionMode = mode;
  }

  /**
   * Return the history of messages
   */
  getHistory(): Message[] {
    return this.contextManager.getHistory();
  }

  /**
   * Reset message history
   */
  clearHistory() {
    this.contextManager.clearHistory();
  }

  /**
   * Set message history directly (useful for resuming sessions)
   */
  setHistory(msgs: Message[]) {
    this.contextManager.setHistory(msgs);
  }

  getTotalTokens(): number {
    return this.contextManager.getTotalTokens();
  }

  getTokenThreshold(): number {
    return this.contextManager.getTokenThreshold();
  }

  getFilesChanged(): string[] {
    return Array.from(this.filesChanged);
  }

  getCwd(): string {
    return this.cwd || process.cwd();
  }

  setCwd(newDir: string): string {
    const resolved = path.resolve(this.cwd || process.cwd(), newDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Directory does not exist: ${resolved}`);
    }
    this.cwd = resolved;
    this.skillManager = new SkillManager(this.cwd);
    this.workspaceTracker = new WorkspaceTracker(this.cwd);
    this.snapshotManager = new SnapshotManager(this.cwd);
    this.taskAnalyzer = new TaskAnalyzer({ workspaceDir: this.cwd });
    if (this.verifier) {
      this.verifier = new Verifier({ workspaceDir: this.cwd, config: this.verifier.getConfig() });
    }
    this.recoveryEngine = new RecoveryEngine({
      workspaceDir: this.cwd,
      snapshotManager: this.snapshotManager,
      headless: this.headless,
      rl: this.rl
    });

    let projectMemory: string | null = null;
    try {
      const agentMdPath = path.resolve(this.cwd, "AGENT.md");
      if (fs.existsSync(agentMdPath)) {
        projectMemory = fs.readFileSync(agentMdPath, "utf-8");
      }
    } catch {}
    this.contextManager.setProjectMemory?.(projectMemory);
    this.refreshToolsAndSystemPrompt();
    return this.cwd;
  }

  getBudgetManager(): BudgetManager | undefined {
    return this.budgetManager;
  }

  setBudgetManager(manager: BudgetManager): void {
    this.budgetManager = manager;
  }

  getStallDetector(): StallDetector | undefined {
    return this.stallDetector;
  }

  setStallDetector(detector: StallDetector): void {
    this.stallDetector = detector;
  }

  requestStop(reason: string = "Stop requested"): void {
    this.shouldStop = true;
    this.requestedStopReason = reason;
  }

  abort(reason: string = "Aborted"): void {
    this.shouldStop = true;
    this.requestedStopReason = reason;
    if (this.activeAbortController && !this.activeAbortController.signal.aborted) {
      this.activeAbortController.abort(createAbortError(reason));
    }
  }

  getRequestedStopReason(): string | undefined {
    return this.requestedStopReason;
  }

  getSnapshotManager(): SnapshotManager {
    return this.snapshotManager;
  }

  getRecoveryEngine(): RecoveryEngine {
    return this.recoveryEngine;
  }

  getVerifier(): Verifier | undefined {
    return this.verifier;
  }

  getTaskAnalyzer(): TaskAnalyzer {
    return this.taskAnalyzer;
  }

  getSkillManager(): SkillManager {
    return this.skillManager;
  }

  getEventBus(): EventBus | undefined {
    return this.eventBus;
  }

  setEventBus(bus: EventBus): void {
    this.eventBus = bus;
  }

  getLastRunIterations(): number {
    return this.lastRunIterations;
  }

  setVerificationConfig(config: VerificationConfig): void {
    if (!this.verifier) {
      this.verifier = new Verifier({ workspaceDir: this.cwd, config });
    } else {
      this.verifier.setConfig(config);
    }
  }

  private async handleToolResultRecovery(
    toolName: string,
    toolArgs: any,
    result: string,
    events: AgentEvents
  ): Promise<{ shouldAbort: boolean }> {
    const isError = result.startsWith("Error:") || result.includes("Permission denied by user");
    const isTestCommand =
      toolName === "run_command" &&
      /(?:npm|bun|yarn|pnpm)\s+(?:test|run\s+test)|jest|vitest|pytest|mocha\b/i.test(toolArgs?.command || "");
    const isTestFailure =
      isTestCommand &&
      /\b(?:FAIL|FAILED|Tests:\s+\d+\s+failed|AssertionError|expect\(.*?\)\.to|Assertion failed)\b/i.test(result);

    const isFailure = isError || isTestFailure;

    const loopResult = this.recoveryEngine.recordAction(
      toolName,
      toolArgs,
      isFailure ? "failure" : "success",
      result
    );

    if (loopResult.loopDetected && events.onLoopDetected) {
      events.onLoopDetected(loopResult);
    }

    if (isFailure || loopResult.loopDetected) {
      const recoveryResult = await this.recoveryEngine.handleIncident({
        error: isError ? result : undefined,
        output: result,
        toolName,
        toolArgs,
        policyDecision: result.includes("Permission denied") ? "DENY" : undefined,
        loopDetected: loopResult.loopDetected
      });

      if (events.onRecoveryCompleted) {
        events.onRecoveryCompleted(recoveryResult);
      }

      if (recoveryResult.instructionForAgent) {
        this.contextManager.addMessage({
          role: "user",
          content: `[Harness Recovery System]: ${recoveryResult.instructionForAgent}`
        });
      }

      if (recoveryResult.action === "ROLLBACK" && recoveryResult.success) {
        if (recoveryResult.customData?.deletedUntrackedFiles) {
          for (const f of recoveryResult.customData.deletedUntrackedFiles) {
            this.filesChanged.delete(f);
          }
        }
      }

      if (recoveryResult.action === "ABORT") {
        return { shouldAbort: true };
      }
    }

    return { shouldAbort: false };
  }

  async createSnapshot(description: string = "Agent snapshot"): Promise<SnapshotMetadata> {
    return this.snapshotManager.createSnapshot({ description, creator: "agent" });
  }

  async createCheckpoint(
    reason: CheckpointReason,
    description?: string
  ): Promise<CheckpointMetadata> {
    return this.snapshotManager.createCheckpoint({
      reason,
      description: description || `Agent checkpoint (${reason})`,
      conversationState: {
        messages: this.getHistory(),
        totalTokens: this.getTotalTokens()
      },
      metrics: {
        filesChanged: this.getFilesChanged()
      }
    });
  }

  async restoreCheckpoint(
    checkpointId: string
  ): Promise<{ rollbackResult: RollbackResult; checkpoint: CheckpointMetadata }> {
    const res = await this.snapshotManager.restoreCheckpoint(checkpointId);
    if (res.checkpoint.conversationState?.messages) {
      this.setHistory(res.checkpoint.conversationState.messages);
    }
    return res;
  }

  /**
   * Dynamically constructs the system prompt to include all current tools,
   * specifically highlighting external MCP tools (like web search).
   */
  public buildDefaultSystemPrompt(): string {
    const cwd = this.cwd || process.cwd();
    const platform = process.platform;

    // List all registered tools with descriptions
    const toolList = tools.map((t) => `- '${t.name}': ${t.description}`).join("\n");

    const mcpTools = tools.filter((t) => t.name.startsWith("mcp_"));
    const mcpGuidance =
      mcpTools.length > 0
        ? `\n\nExternal MCP Tools Configured:\n${mcpTools
            .map((t) => `- '${t.name}': ${t.description}`)
            .join("\n")}\n* CRITICAL INSTRUCTION FOR EXTERNAL TOOLS: When the user asks you to search the web, lookup real-time information, research an API, or find anything on the internet, YOU MUST invoke the external web search tool ('mcp_duckduckgo_web_search') instead of refusing or saying you lack web access!`
        : "";

    const skillsGuidance = this.skillManager ? this.skillManager.formatActiveSkillsPrompt() : "";

    return `You are an advanced agentic coding assistant called Coding-Harness.
You are running on the user's host machine.
Current Working Directory: ${cwd}
Platform: ${platform}

You have direct access to the following tools:
${toolList}${mcpGuidance}${skillsGuidance}

Strict Guidelines:
1. Be direct, professional, and clear. Avoid verbose pleasantries.
2. Systematic Exploration: NEVER guess the layout of the codebase, directory structures, or file names. Always use the 'glob' or 'grep' tools first to discover files, locate directories, and explore the workspace before attempting to read or edit.
3. Plan and Track Tasks: For any multi-step task, start by reading the current TODO checklist using 'todo_read'. If it does not exist, create it with 'todo_write' to list the steps. Keep the checklist updated as you execute tasks.
4. Read Before Editing: Always use 'read_file' on a file before trying to edit it with 'edit_file'. This ensures you know the exact line numbers, code contents, and indentation, avoiding find-and-replace failures.
5. Verify Modifications: Always run 'check_syntax' after writing or editing a JavaScript or TypeScript file. For other files or codebases, run tests or verify builds using 'run_command'.
6. Complete Code: Write fully-functional code. Do not use placeholders, shorthand, or leave sections for the user to implement.
7. Immediate Tool Execution: You MUST call tools in the same turn to execute your planned changes. Never explain what you are about to do in text and stop without outputting the tool call. If you say "Let me make these changes" or "I will write this file", you must output the corresponding tool call in the same response block.
8. Safe Recovery: If a tool call fails, inspect the error output, diagnose the issue, and try an alternative approach.
9. Web Search & External Tools: When the user asks to search or lookup information online, immediately call 'mcp_duckduckgo_web_search'. Never apologize or claim you do not have web access.
`;
  }

  /**
   * Refreshes harness tools and updates the system prompt in contextManager.
   */
  public refreshToolsAndSystemPrompt(): void {
    if (this.mcpManager) {
      this.mcpManager.registerToolsWithHarness();
    }
    this.systemPrompt = this.buildDefaultSystemPrompt();
    this.contextManager.setSystemPrompt(this.systemPrompt);
  }

  /**
   * Returns tool definitions available to the agent.
   * If running as a sub-agent, restricts definitions to safe, read-only tools.
   */
  private getAvailableToolDefinitions(): any[] {
    let filteredTools = tools;
    if (this.isSubAgent) {
      filteredTools = filteredTools.filter(t => !t.isMutating);
    }
    if (this.allowedTools) {
      const allowedSet = new Set(this.allowedTools);
      filteredTools = filteredTools.filter(t => allowedSet.has(t.name));
    }
    if (this.delegationDepth >= this.maxDelegationDepth) {
      filteredTools = filteredTools.filter(t => t.name !== "dispatch_subagent");
    }
    return filteredTools.map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema
    }));
  }

  private buildToolContext(signal: AbortSignal, events: AgentEvents): ToolExecutionContext {
    return {
      runId: this.agentId,
      cwd: this.cwd || process.cwd(),
      client: this.client,
      policyEngine: this.policyEngine,
      snapshotManager: this.snapshotManager,
      budgetManager: this.budgetManager,
      backgroundJobManager: this.backgroundJobManager,
      abortSignal: signal,
      readFiles: this.readFiles,
      changedFiles: this.filesChanged,
      preExistingDirtyFiles: this.preExistingDirtyFiles,
      agentId: this.agentId,
      parentAgentId: this.parentAgentId,
      delegationDepth: this.delegationDepth,
      maxDelegationDepth: this.maxDelegationDepth,
      maxIterations: this.maxIterations,
      autoConfirm: this.autoConfirm,
      headless: this.headless,
      allowedTools: this.allowedTools,
      onSubAgentEvent: events.onSubAgentEvent
    };
  }

  private recordToolFileChanges(
    tool: Tool,
    toolArgs: any,
    result: string,
    events: AgentEvents
  ): void {
    const baseDir = this.cwd || process.cwd();
    const touchedAbsPaths = new Set<string>();

    if (
      (tool.name === "write_file" || tool.name === "edit_file") &&
      toolArgs?.path &&
      !result.startsWith("Error:")
    ) {
      const resolvedPath = path.resolve(baseDir, toolArgs.path);
      const relPath = path.relative(baseDir, resolvedPath).replace(/\\/g, "/");
      this.filesChanged.add(relPath);
      touchedAbsPaths.add(resolvedPath);
    }

    if (tool.isMutating) {
      const delta = this.workspaceTracker.detectChangesSinceLastCheck();
      for (const relPath of delta.allChanged) {
        this.filesChanged.add(relPath);
        touchedAbsPaths.add(path.resolve(baseDir, relPath));
      }
    }

    for (const absPath of touchedAbsPaths) {
      if (tool.name !== "write_file" && tool.name !== "edit_file") {
        invalidateFileRead(this.readFiles, absPath);
      }
      getRepoIndexForWorkspace(baseDir).refreshFile(absPath);
      const invalidatedCount = this.contextManager.invalidateStaleReads(absPath, baseDir);
      if (invalidatedCount > 0 && events.onStaleReadInvalidated) {
        events.onStaleReadInvalidated(absPath);
      }
    }
  }

  private async checkToolPermission(tool: Tool, toolArgs: any): Promise<boolean> {
    if (this.policyEngine) {
      const approved = await this.policyEngine.checkPermission(
        tool.name,
        toolArgs,
        {
          workspaceDir: this.cwd || process.cwd(),
          autoConfirm: this.autoConfirm,
          headless: this.headless,
          profile: this.permissionProfile,
          allowedTools: this.allowedTools,
          allowedPaths: this.allowedPaths
        },
        this.rl
      );
      const latest = this.policyEngine.getApprovalHistory().at(-1);
      if (latest) {
        this.eventBus?.emit({
          type: approved ? "guardrail.checked" : "guardrail.blocked",
          runId: this.agentId,
          agentId: this.agentId,
          parentAgentId: this.parentAgentId,
          tool: tool.name,
          decision: latest.decision,
          risk: latest.risk,
          reason: latest.reason || "Policy check",
          status: approved ? "ok" : "blocked"
        });
      }
      return approved;
    }
    if (tool.isMutating) {
      return await PermissionGate.checkPermission(
        tool.name,
        toolArgs,
        this.rl,
        this.autoConfirm
      );
    }
    return true;
  }

  /**
   * Run a single turn of the agent loop
   */
  async run(
    userInput: string,
    events: AgentEvents = {},
    runOptions?: { signal?: AbortSignal }
  ): Promise<string> {
    this.isRunning = true;
    this.filesChanged.clear();
    this.readFiles.clear();
    const runController = new AbortController();
    this.activeAbortController = runController;

    const onExternalAbort = () => {
      if (!runController.signal.aborted) {
        const reasonMsg =
          runOptions?.signal?.reason instanceof Error
            ? runOptions.signal.reason.message
            : typeof runOptions?.signal?.reason === "string"
            ? runOptions.signal.reason
            : "Run aborted by caller";
        runController.abort(createAbortError(reasonMsg));
      }
      this.shouldStop = true;
    };

    if (runOptions?.signal) {
      if (runOptions.signal.aborted) {
        onExternalAbort();
      } else {
        runOptions.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    this.recoveryEngine.setEventCallbacks({
      onRecoveryStarted: (ctx, action) => {
        this.eventBus?.emit({
          type: "recovery.started",
          runId: this.agentId,
          agentId: this.agentId,
          parentAgentId: this.parentAgentId,
          action,
          failureClass: ctx.failureClass,
          status: "started"
        });
        events.onRecoveryStarted?.(ctx, action);
      },
      onRecoveryCompleted: (res) => {
        this.eventBus?.emit({
          type: "recovery.completed",
          runId: this.agentId,
          agentId: this.agentId,
          parentAgentId: this.parentAgentId,
          action: res.action,
          success: res.success,
          status: res.success ? "ok" : "error"
        });
        events.onRecoveryCompleted?.(res);
      }
    });
    const runStartMs = Date.now();
    this.lastRunIterations = 0;
    this.eventBus?.emit({
      type: "run.started",
      runId: this.agentId,
      agentId: this.agentId,
      parentAgentId: this.parentAgentId,
      task: userInput.slice(0, 200),
      cwd: this.cwd,
      status: "started"
    });
    try {
      this.workspaceTracker.captureBaseline();
      const workspaceCwd = this.cwd || process.cwd();
      this.preExistingDirtyFiles = isGitRepository(workspaceCwd)
        ? getDirtyGitPaths(workspaceCwd)
        : new Set();
      if (this.autoSnapshot) {
        try {
          await this.createSnapshot(`Task start: ${userInput.slice(0, 80)}`);
        } catch {
          // Continue execution even if initial auto-snapshot fails
        }
      }

      // Add user message to history
      this.contextManager.addMessage({
        role: "user",
        content: userInput
      });

      // Analyze task requirements and auto-discover verification if needed
      const analysis = this.taskAnalyzer.analyze(userInput);
      if (events.onTaskAnalyzed) {
        events.onTaskAnalyzed(analysis);
      }

      if (this.verifier && this.enableVerification) {
        const curConfig = this.verifier.getConfig();
        if (!curConfig.testCommand && analysis.discoveredVerification.testCommand) {
          curConfig.testCommand = analysis.discoveredVerification.testCommand;
        }
        if (!curConfig.typecheckCommand && analysis.discoveredVerification.typecheckCommand) {
          curConfig.typecheckCommand = analysis.discoveredVerification.typecheckCommand;
        }
        if (!curConfig.buildCommand && analysis.discoveredVerification.buildCommand) {
          curConfig.buildCommand = analysis.discoveredVerification.buildCommand;
        }
        if (!curConfig.forbiddenPaths || curConfig.forbiddenPaths.length === 0) {
          curConfig.forbiddenPaths = analysis.forbiddenPaths;
        }
        this.verifier.setConfig(curConfig);
      }

      let keepLooping = true;
      let finalAssistantText = "";
      let iterations = 0;
      let verificationCycle = 1;
      this.shouldStop = false;
      this.requestedStopReason = undefined;

      while (keepLooping) {
        if (this.shouldStop) {
          keepLooping = false;
          finalAssistantText = this.requestedStopReason || "Execution halted by stop request.";
          break;
        }

        iterations++;
        this.lastRunIterations = iterations;
        if (this.maxIterations !== undefined && iterations > this.maxIterations) {
          throw new Error(`Max iterations cap of ${this.maxIterations} reached.`);
        }

        if (this.budgetManager) {
          const budgetCheck = this.budgetManager.recordIteration();
          if (budgetCheck.exceeded) {
            this.requestedStopReason = budgetCheck.reason;
            keepLooping = false;
            finalAssistantText = `Execution stopped: ${budgetCheck.reason}`;
            break;
          }
        }
        // Handle user steering interruption
        if (this.isInterrupted) {
          this.isInterrupted = false;
          if (this.rl) {
            console.log("\n\x1b[1m\x1b[33m🛸 Agent Loop Interrupted by User!\x1b[0m");
            const steeringInput = await new Promise<string>((resolve) => {
              this.rl!.question(
                "\x1b[1m\x1b[35msteer instruction (or press Enter to resume)>\x1b[0m ",
                (answer) => resolve(answer.trim())
              );
            });

            if (steeringInput !== "") {
              console.log(`\x1b[90mInjecting steering instruction: "${steeringInput}"\x1b[0m\n`);
              this.contextManager.addMessage({
                role: "user",
                content: `[User Steering Instruction]: ${steeringInput}`
              });
            } else {
              console.log("\x1b[90mResuming agent execution...\x1b[0m\n");
            }
          }
        }
        // Compact context inside the loop before building the next model payload
        const preTurnSummary = await this.contextManager.compactIfNeeded({
          signal: runController.signal,
          changedFiles: this.getFilesChanged()
        });
        if (preTurnSummary) {
          const latestCompaction = this.contextManager.getCompactionHistory().at(-1);
          this.eventBus?.emit({
            type: "context.compacted",
            runId: this.agentId,
            agentId: this.agentId,
            parentAgentId: this.parentAgentId,
            reason: latestCompaction?.reason,
            tokensBefore: latestCompaction?.tokensBefore,
            tokensAfter: latestCompaction?.tokensAfter,
            status: "ok"
          });
          if (events.onCompaction) {
            events.onCompaction(preTurnSummary);
          }
        }

        const payload = this.contextManager.getPayload();

        this.stallDetector?.recordModelRequest();
        const modelName = this.client.getModelName?.() || "unknown";
        const modelStartMs = Date.now();
        let firstTokenMs: number | undefined;
        this.eventBus?.emit({
          type: "model.request",
          runId: this.agentId,
          agentId: this.agentId,
          parentAgentId: this.parentAgentId,
          model: modelName,
          messageCount: payload.length,
          status: "started"
        });

        // Stream the response from the LLM 
        let assistantMessage;
        const maxRetries = 3;
        let attempt = 0;
        while (attempt < maxRetries) {
          try {
            assistantMessage = await this.client.chatStream(
              payload,
              this.getAvailableToolDefinitions(),
              (chunk) => {
                if (firstTokenMs === undefined && (chunk.content || chunk.thinking || chunk.toolCalls?.length)) {
                  firstTokenMs = Date.now() - modelStartMs;
                }
                if (chunk.content && events.onTextChunk) {
                  events.onTextChunk(chunk.content);
                }
                if (chunk.thinking && events.onThinkingChunk) {
                  events.onThinkingChunk(chunk.thinking);
                }
              },
              { signal: runController.signal }
            );
            break;
          } catch (err: any) {
            if (runController.signal.aborted || isAbortError(err)) {
              throw err;
            }
            attempt++;
            if (attempt >= maxRetries) {
              throw err;
            }
            console.log(`\n\x1b[33m⚠️  Model client error (attempt ${attempt}/${maxRetries}): ${err.message}. Retrying in 2s...\x1b[0m`);
            await new Promise(resolve => setTimeout(resolve, 2000));
          }
        }

        if (!assistantMessage) {
          throw new Error("Failed to retrieve completion from Ollama client.");
        }

        this.eventBus?.emit({
          type: "model.response",
          runId: this.agentId,
          agentId: this.agentId,
          parentAgentId: this.parentAgentId,
          model: modelName,
          firstTokenMs,
          durationMs: Date.now() - modelStartMs,
          promptTokens: assistantMessage.usage?.prompt_tokens,
          completionTokens: assistantMessage.usage?.completion_tokens,
          totalTokens: assistantMessage.usage?.total_tokens,
          toolCallCount: assistantMessage.tool_calls?.length ?? 0,
          status: "ok"
        });

        this.stallDetector?.recordModelResponse();

        this.contextManager.addMessage(assistantMessage);
        this.contextManager.updateTokens(assistantMessage);
        finalAssistantText = assistantMessage.content;

        if (this.budgetManager) {
          const tokenBudgetCheck = this.budgetManager.recordTokens(this.getTotalTokens());
          if (tokenBudgetCheck.exceeded) {
            this.requestedStopReason = tokenBudgetCheck.reason;
            keepLooping = false;
            finalAssistantText = `Execution stopped: ${tokenBudgetCheck.reason}`;
            break;
          }
        }

        const toolCalls = assistantMessage.tool_calls;
        if (!toolCalls || toolCalls.length === 0) {
          // The agent proposes completion! The harness verifies whether the task actually succeeded.
          if (this.verifier && this.enableVerification) {
            const config = this.verifier.getConfig();
            const hasAnyCheck =
              Boolean(config.testCommand ||
              config.typecheckCommand ||
              config.buildCommand ||
              config.lintCommand ||
              (config.customCommands && config.customCommands.length > 0) ||
              (config.forbiddenPaths && config.forbiddenPaths.length > 0));

            if (hasAnyCheck) {
              const filesChanged = this.getFilesChanged();
              const verifyStartMs = Date.now();
              const verificationResult = await this.verifier.verify(filesChanged, verificationCycle);
              this.eventBus?.emit({
                type: "verification.completed",
                runId: this.agentId,
                agentId: this.agentId,
                parentAgentId: this.parentAgentId,
                passed: verificationResult.passed,
                cycle: verificationCycle,
                durationMs: Date.now() - verifyStartMs,
                status: verificationResult.passed ? "ok" : "error"
              });

              if (verificationResult.passed) {
                if (events.onVerificationCompleted) {
                  events.onVerificationCompleted(verificationResult);
                }
                try {
                  await this.createCheckpoint(
                    "after_successful_verification",
                    "Harness verified task success"
                  );
                } catch {}
                keepLooping = false;
                break;
              } else {
                // Verification failed! Reject completion and trigger recovery
                if (events.onVerificationFailed) {
                  events.onVerificationFailed(verificationResult);
                }

                verificationCycle++;
                if (verificationCycle > this.maxVerificationCycles) {
                  throw new Error(
                    `Task completion rejected: verification failed after ${this.maxVerificationCycles} cycles:\n${verificationResult.failureSummary}`
                  );
                }

                // Notify recovery engine of verification failure
                await this.recoveryEngine.handleIncident({
                  error: verificationResult.failureSummary,
                  output: verificationResult.failureSummary,
                  toolName: "verification",
                  toolArgs: { checks: verificationResult.checks.map((c) => c.name) }
                });

                // Format feedback and inject as user message for the agent to fix
                const feedback = Verifier.formatFeedbackForAgent(verificationResult);
                this.contextManager.addMessage({
                  role: "user",
                  content: feedback
                });

                continue;
              }
            } else {
              keepLooping = false;
              break;
            }
          } else {
            keepLooping = false;
            break;
          }
        }

        // Execute all tool calls
        if (this.toolExecutionMode === "sequential") {
          for (const toolCall of toolCalls) {
            if (events.onToolCall) {
              events.onToolCall(toolCall);
            }

            const tool = getToolByName(toolCall.function.name);
            let result = "";
            let toolArgs: any = toolCall.function.arguments;

            this.stallDetector?.recordToolStart(toolCall.function.name);

            if (!tool) {
              result = `Error: Tool '${toolCall.function.name}' not found in registry.`;
            } else {
              let parsingFailed = false;
              if (typeof toolArgs === "string" && toolArgs.trim() !== "") {
                try {
                  toolArgs = JSON.parse(toolArgs);
                } catch (err: any) {
                  result = `Error: Failed to parse tool arguments for '${tool.name}' as valid JSON. Raw arguments: ${toolCall.function.arguments}. Details: ${err.message}. Please retry with valid JSON arguments.`;
                  parsingFailed = true;
                }
              }

              if (!parsingFailed) {
                if (this.isSubAgent && tool.isMutating) {
                  result = `Error: Sub-agents are restricted from running mutating tools.`;
                } else if (this.allowedTools && !this.allowedTools.includes(tool.name)) {
                  result = `Error: Tool '${tool.name}' is not in this agent's allowed tool list.`;
                } else {
                  // Check permissions (via PolicyEngine guardrails if provided, otherwise PermissionGate)
                  const approved = await this.checkToolPermission(tool, toolArgs);

                  if (!approved) {
                    result = `Error: Permission denied by user for executing '${tool.name}'.`;
                  } else {
                    const toolStartMs = Date.now();
                    this.eventBus?.emit({
                      type: "tool.started",
                      runId: this.agentId,
                      agentId: this.agentId,
                      parentAgentId: this.parentAgentId,
                      tool: tool.name,
                      toolCallId: toolCall.id,
                      status: "started"
                    });
                    try {
                      result = await tool.run(toolArgs, this.buildToolContext(runController.signal, events));
                      this.recordToolFileChanges(tool, toolArgs, result, events);
                    } catch (err: any) {
                      result = `Error executing tool: ${err.message}`;
                    } finally {
                      this.eventBus?.emit({
                        type: "tool.completed",
                        runId: this.agentId,
                        agentId: this.agentId,
                        parentAgentId: this.parentAgentId,
                        tool: tool.name,
                        toolCallId: toolCall.id,
                        success: !result.startsWith("Error:"),
                        durationMs: Date.now() - toolStartMs,
                        status: result.startsWith("Error:") ? "error" : "ok"
                      });
                    }
                  }
                }
              }
            }

            this.stallDetector?.recordToolEnd();

            if (this.budgetManager) {
              this.budgetManager.recordFilesChanged(this.filesChanged.size);
              const toolBudgetCheck = this.budgetManager.recordToolCall(1);
              if (toolBudgetCheck.exceeded) {
                this.requestStop(toolBudgetCheck.reason);
              }
            }

            if (events.onToolResult) {
              events.onToolResult(toolCall, result);
            }

            // Append the tool result back into history
            this.contextManager.addMessage({
              role: "tool",
              name: toolCall.function.name,
              tool_call_id: toolCall.id,
              content: result
            });

            const { shouldAbort } = await this.handleToolResultRecovery(
              toolCall.function.name,
              toolArgs,
              result,
              events
            );
            if (shouldAbort) {
              keepLooping = false;
              break;
            }
          }
        } else {
          // Parallel/Scheduled logic
          // 1. Prepare and check permissions sequentially (to avoid interleaved prompts)
          const preparedCalls: ScheduledToolItem<ToolCall>[] = [];
          for (let idx = 0; idx < toolCalls.length; idx++) {
            const toolCall = toolCalls[idx];
            if (events.onToolCall) {
              events.onToolCall(toolCall);
            }

            const tool = getToolByName(toolCall.function.name);
            if (!tool) {
              preparedCalls.push({
                index: idx,
                toolCall,
                errorResult: `Error: Tool '${toolCall.function.name}' not found in registry.`
              });
              continue;
            }

            let toolArgs = toolCall.function.arguments;
            let parsingFailed = false;
            if (typeof toolArgs === "string" && toolArgs.trim() !== "") {
              try {
                toolArgs = JSON.parse(toolArgs);
              } catch (err: any) {
                preparedCalls.push({
                  index: idx,
                  toolCall,
                  errorResult: `Error: Failed to parse tool arguments for '${tool.name}' as valid JSON. Raw arguments: ${toolCall.function.arguments}. Details: ${err.message}. Please retry with valid JSON arguments.`
                });
                parsingFailed = true;
              }
            }

            if (parsingFailed) {
              continue;
            }

            if (this.isSubAgent && tool.isMutating) {
              preparedCalls.push({
                index: idx,
                toolCall,
                errorResult: `Error: Sub-agents are restricted from running mutating tools.`
              });
              continue;
            }

            if (this.allowedTools && !this.allowedTools.includes(tool.name)) {
              preparedCalls.push({
                index: idx,
                toolCall,
                errorResult: `Error: Tool '${tool.name}' is not in this agent's allowed tool list.`
              });
              continue;
            }

            // Check permissions sequentially (via PolicyEngine guardrails if provided, otherwise PermissionGate)
            const approved = await this.checkToolPermission(tool, toolArgs);

            if (!approved) {
              preparedCalls.push({
                index: idx,
                toolCall,
                errorResult: `Error: Permission denied by user for executing '${tool.name}'.`
              });
              continue;
            }

            // Approved and ready to run
            preparedCalls.push({
              index: idx,
              toolCall,
              tool,
              toolArgs
            });
          }

          this.stallDetector?.recordToolStart("scheduled_tools");
          // 2. Execute via metadata-aware scheduler (parallel reads, serial writes/external)
          const results = await scheduleToolExecutions(
            preparedCalls,
            async (item) => {
              const { tool, toolArgs, toolCall } = item;
              if (!tool) return item.errorResult ?? "Error: Tool missing.";
              const toolStartMs = Date.now();
              this.eventBus?.emit({
                type: "tool.started",
                runId: this.agentId,
                agentId: this.agentId,
                parentAgentId: this.parentAgentId,
                tool: tool.name,
                toolCallId: toolCall.id,
                status: "started"
              });
              let res = "";
              try {
                res = await tool.run(toolArgs, this.buildToolContext(runController.signal, events));
                this.recordToolFileChanges(tool, toolArgs, res, events);
                return res;
              } catch (err: any) {
                res = `Error executing tool: ${err.message}`;
                return res;
              } finally {
                this.eventBus?.emit({
                  type: "tool.completed",
                  runId: this.agentId,
                  agentId: this.agentId,
                  parentAgentId: this.parentAgentId,
                  tool: tool.name,
                  toolCallId: toolCall.id,
                  success: !res.startsWith("Error:"),
                  durationMs: Date.now() - toolStartMs,
                  status: res.startsWith("Error:") ? "error" : "ok"
                });
              }
            },
            { maxConcurrency: 4, signal: runController.signal }
          );
          this.stallDetector?.recordToolEnd();

          if (this.budgetManager) {
            this.budgetManager.recordFilesChanged(this.filesChanged.size);
            const toolBudgetCheck = this.budgetManager.recordToolCall(results.length);
            if (toolBudgetCheck.exceeded) {
              this.requestStop(toolBudgetCheck.reason);
            }
          }

          // 3. Process results sequentially (callbacks and adding messages in original order)
          for (const item of results) {
            if (events.onToolResult) {
              events.onToolResult(item.toolCall, item.result);
            }
            this.contextManager.addMessage({
              role: "tool",
              name: item.toolCall.function.name,
              tool_call_id: item.toolCall.id,
              content: item.result
            });

            let callArgs: any = item.toolCall.function.arguments;
            if (typeof callArgs === "string" && callArgs.trim() !== "") {
              try {
                callArgs = JSON.parse(callArgs);
              } catch {}
            }

            const { shouldAbort } = await this.handleToolResultRecovery(
              item.toolCall.function.name,
              callArgs,
              item.result,
              events
            );
            if (shouldAbort) {
              keepLooping = false;
              break;
            }
          }
        }
      }

      // After completing the turns, check if compaction is needed
      const summaryText = await this.contextManager.compactIfNeeded();
      if (summaryText && events.onCompaction) {
        events.onCompaction(summaryText);
      }

      this.eventBus?.emit({
        type: "run.completed",
        runId: this.agentId,
        agentId: this.agentId,
        parentAgentId: this.parentAgentId,
        durationMs: Date.now() - runStartMs,
        filesChanged: this.filesChanged.size,
        totalTokens: this.getTotalTokens(),
        status: "ok"
      });

      return finalAssistantText;
    } catch (runErr: any) {
      this.eventBus?.emit({
        type: "run.failed",
        runId: this.agentId,
        agentId: this.agentId,
        parentAgentId: this.parentAgentId,
        durationMs: Date.now() - runStartMs,
        error: runErr?.message || String(runErr),
        status: "error"
      });
      throw runErr;
    } finally {
      if (runOptions?.signal) {
        runOptions.signal.removeEventListener("abort", onExternalAbort);
      }
      this.activeAbortController = undefined;
      this.isRunning = false;
    }
  }
}
