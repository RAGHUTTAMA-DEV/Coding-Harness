/**
 * Task Runner
 * Coordinates long-running task execution, pause/resume signaling, budget enforcement,
 * and state transitions.
 * Specification Reference: Sections 23, 24, 25.
 */

import { Agent } from "../agent";
import { BudgetManager } from "./budgetManager";
import { StallDetector } from "./stallDetector";
import { TaskStore } from "./taskStore";
import {
  ExecutionBudgets,
  StallTimeouts,
  TaskRecord,
  TaskRunnerEvents,
  TaskState
} from "./types";

export interface TaskRunnerOptions {
  workspaceDir?: string;
  taskStore?: TaskStore;
  budgets?: ExecutionBudgets;
  stallTimeouts?: StallTimeouts;
  events?: TaskRunnerEvents;
}

export interface StartTaskOptions {
  runId?: string;
  agent: Agent;
  task: string;
  budgets?: ExecutionBudgets;
}

export interface ResumeTaskOptions {
  agent: Agent;
  additionalBudgets?: Partial<ExecutionBudgets>;
}

export class TaskRunner {
  private workspaceDir: string;
  private taskStore: TaskStore;
  private defaultBudgets?: ExecutionBudgets;
  private stallTimeouts?: StallTimeouts;
  private events: TaskRunnerEvents;

  // Track in-flight pause signals keyed by runId
  private pauseSignals: Set<string> = new Set();
  // Track in-flight cancel signals keyed by runId
  private cancelSignals: Set<string> = new Set();
  // Track active running agents keyed by runId
  private activeAgents: Map<string, Agent> = new Map();

  constructor(options: TaskRunnerOptions = {}) {
    this.workspaceDir = options.workspaceDir || process.cwd();
    this.taskStore = options.taskStore || new TaskStore(this.workspaceDir);
    this.defaultBudgets = options.budgets;
    this.stallTimeouts = options.stallTimeouts;
    this.events = options.events || {};
  }

  public getTaskStore(): TaskStore {
    return this.taskStore;
  }

  /**
   * Scans persisted tasks for any left RUNNING/WAITING/RECOVERING from a crashed process
   * and transitions them to PAUSED with interrupted in-flight tool calls marked.
   */
  public recoverCrashedTasks(): TaskRecord[] {
    return this.taskStore.recoverInterruptedTasks();
  }

  /**
   * Request that an active running task be paused at the next turn boundary.
   */
  public pauseTask(runId: string): boolean {
    const record = this.taskStore.getTask(runId);
    if (!record) return false;

    if (record.state !== "RUNNING" && record.state !== "WAITING" && record.state !== "RECOVERING") {
      return false;
    }

    this.pauseSignals.add(runId);
    const activeAgent = this.activeAgents.get(runId);
    if (activeAgent) {
      activeAgent.requestStop("Paused by user request");
    }
    return true;
  }

  /**
   * Cancel a task.
   */
  public cancelTask(runId: string): boolean {
    const record = this.taskStore.getTask(runId);
    if (!record) return false;

    this.cancelSignals.add(runId);
    const activeAgent = this.activeAgents.get(runId);
    if (activeAgent) {
      activeAgent.requestStop("Cancelled by user request");
    }
    record.state = "CANCELLED";
    record.updatedAt = new Date().toISOString();
    record.stopReason = "Cancelled by user";
    this.taskStore.saveTask(record);

    if (this.events.onStateChange) {
      this.events.onStateChange("CANCELLED", record);
    }
    return true;
  }

  /**
   * Get the current status and metrics of a task.
   */
  public getTaskStatus(runId: string): TaskRecord | null {
    return this.taskStore.getTask(runId);
  }

  /**
   * Start a new long-running task execution.
   */
  public async startTask(options: StartTaskOptions): Promise<TaskRecord> {
    const runId =
      options.runId || `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();

    const budgets: ExecutionBudgets = {
      ...this.defaultBudgets,
      ...options.budgets
    };

    const budgetManager = new BudgetManager({ budgets });
    const stallDetector = new StallDetector(this.stallTimeouts);

    const record: TaskRecord = {
      runId,
      state: "CREATED",
      task: options.task,
      cwd: this.workspaceDir,
      createdAt: now,
      updatedAt: now,
      currentIteration: 0,
      budgets,
      consumption: budgetManager.getConsumption(),
      conversationHistory: [],
      filesChanged: []
    };

    this.taskStore.saveTask(record);
    return this.executeTaskLoop(record, options.agent, budgetManager, stallDetector);
  }

  /**
   * Resume a previously paused, interrupted, or stopped task.
   */
  public async resumeTask(runId: string, options: ResumeTaskOptions): Promise<TaskRecord> {
    const record = this.taskStore.getTask(runId);
    if (!record) {
      throw new Error(`Task with runId '${runId}' not found.`);
    }

    if (record.state === "COMPLETED") {
      throw new Error(`Task '${runId}' is already COMPLETED and cannot be resumed.`);
    }

    // Apply any additional budget (e.g. extending iteration limit)
    if (options.additionalBudgets) {
      record.budgets = {
        ...record.budgets,
        ...options.additionalBudgets
      };
    }

    const budgetManager = new BudgetManager({
      budgets: record.budgets,
      initialConsumption: record.consumption
    });
    budgetManager.resume();

    const stallDetector = new StallDetector(this.stallTimeouts);

    // Restore conversation history into agent
    if (record.conversationHistory && record.conversationHistory.length > 0) {
      options.agent.setHistory(record.conversationHistory);
    }

    // Clear any leftover pause/cancel signals
    this.pauseSignals.delete(runId);
    this.cancelSignals.delete(runId);

    record.state = "RUNNING";
    record.stopReason = undefined;
    record.updatedAt = new Date().toISOString();
    this.taskStore.saveTask(record);

    if (this.events.onStateChange) {
      this.events.onStateChange("RUNNING", record);
    }

    return this.executeTaskLoop(record, options.agent, budgetManager, stallDetector, true);
  }

  private async executeTaskLoop(
    record: TaskRecord,
    agent: Agent,
    budgetManager: BudgetManager,
    stallDetector: StallDetector,
    isResuming: boolean = false
  ): Promise<TaskRecord> {
    this.transitionState(record, "RUNNING");

    // Attach runtime monitors to the agent
    agent.setBudgetManager(budgetManager);
    agent.setStallDetector(stallDetector);

    this.activeAgents.set(record.runId, agent);

    try {
      const taskInput = isResuming
        ? `[Resume Task]: Continue executing task: ${record.task}`
        : record.task;

      // Run agent turn loop with runtime interception
      await agent.run(taskInput, {
        onToolCall: () => {
          stallDetector.recordToolStart("tool");
          const budgetCheck = budgetManager.recordToolCall();
          if (budgetCheck.exceeded) {
            agent.requestStop(budgetCheck.reason || "Tool calls budget exceeded");
          }
        },
        onToolResult: () => {
          stallDetector.recordToolEnd();
        },
        onTextChunk: () => {
          stallDetector.recordModelResponse();
        },
        onThinkingChunk: () => {
          stallDetector.recordModelResponse();
        }
      });

      // Synchronize latest state
      this.syncRecordState(record, agent, budgetManager);

      // Check if paused or cancelled by signal
      const stopReason = agent.getRequestedStopReason();
      if (this.pauseSignals.has(record.runId) || (stopReason && stopReason.toLowerCase().includes("pause"))) {
        this.pauseSignals.delete(record.runId);
        this.transitionState(record, "PAUSED", stopReason || "Paused by user request");
      } else if (this.cancelSignals.has(record.runId) || (stopReason && stopReason.toLowerCase().includes("cancel"))) {
        this.cancelSignals.delete(record.runId);
        this.transitionState(record, "CANCELLED", stopReason || "Cancelled by user request");
      } else {
        const budgetCheck = budgetManager.checkBudget();
        if (budgetCheck.exceeded) {
          this.transitionState(record, "PAUSED", budgetCheck.reason);
        } else if (stopReason) {
          this.transitionState(record, "PAUSED", stopReason);
        } else {
          this.transitionState(record, "COMPLETED");
        }
      }
    } catch (err: any) {
      this.syncRecordState(record, agent, budgetManager);
      const budgetCheck = budgetManager.checkBudget();
      const stopReason = agent.getRequestedStopReason();

      if (budgetCheck.exceeded) {
        this.transitionState(record, "PAUSED", budgetCheck.reason);
      } else if (this.pauseSignals.has(record.runId) || (stopReason && stopReason.toLowerCase().includes("pause"))) {
        this.pauseSignals.delete(record.runId);
        this.transitionState(record, "PAUSED", stopReason || "Paused by user request");
      } else if (this.cancelSignals.has(record.runId) || (stopReason && stopReason.toLowerCase().includes("cancel"))) {
        this.cancelSignals.delete(record.runId);
        this.transitionState(record, "CANCELLED", stopReason || "Cancelled by user request");
      } else {
        record.error = err.message;
        this.transitionState(record, "FAILED", err.message);
      }
    } finally {
      this.activeAgents.delete(record.runId);
      budgetManager.pause();
      this.taskStore.saveTask(record);
    }

    return record;
  }

  private syncRecordState(record: TaskRecord, agent: Agent, budgetManager: BudgetManager): void {
    record.conversationHistory = agent.getHistory();
    record.filesChanged = agent.getFilesChanged();
    record.consumption = budgetManager.getConsumption();
    record.currentIteration = record.consumption.iterations;
    record.updatedAt = new Date().toISOString();
  }

  private transitionState(record: TaskRecord, newState: TaskState, reason?: string): void {
    record.state = newState;
    if (reason) {
      record.stopReason = reason;
    }
    record.updatedAt = new Date().toISOString();
    this.taskStore.saveTask(record);

    if (this.events.onStateChange) {
      this.events.onStateChange(newState, record);
    }
  }
}
