/**
 * Execution Budget Manager
 * Enforces resource constraints (iterations, tool calls, wall-clock time, tokens, files changed)
 * and safely halts long-running execution when budgets are exhausted.
 * Specification Reference: Section 24 and Section 34 (Integration Test 8).
 */

import {
  BudgetCheckResult,
  BudgetConsumption,
  ExecutionBudgets
} from "./types";

export interface BudgetManagerOptions {
  budgets?: ExecutionBudgets;
  initialConsumption?: Partial<BudgetConsumption>;
}

export class BudgetManager {
  private budgets: ExecutionBudgets;
  private consumption: BudgetConsumption;
  private startTimeMs: number;
  private accumulatedTimeMs: number = 0;

  constructor(options: BudgetManagerOptions = {}) {
    this.budgets = {
      maxIterations: options.budgets?.maxIterations ?? 100,
      maxToolCalls: options.budgets?.maxToolCalls ?? 300,
      maxExecutionTimeSeconds: options.budgets?.maxExecutionTimeSeconds ?? 3600,
      maxTokens: options.budgets?.maxTokens ?? 200000,
      maxFilesChanged: options.budgets?.maxFilesChanged ?? 100
    };

    this.consumption = {
      iterations: options.initialConsumption?.iterations ?? 0,
      toolCalls: options.initialConsumption?.toolCalls ?? 0,
      executionTimeSeconds: options.initialConsumption?.executionTimeSeconds ?? 0,
      tokens: options.initialConsumption?.tokens ?? 0,
      filesChanged: options.initialConsumption?.filesChanged ?? 0
    };

    this.accumulatedTimeMs = this.consumption.executionTimeSeconds * 1000;
    this.startTimeMs = Date.now();
  }

  public getBudgets(): ExecutionBudgets {
    return { ...this.budgets };
  }

  public getConsumption(): BudgetConsumption {
    this.updateElapsedTime();
    return { ...this.consumption };
  }

  public updateBudgets(newBudgets: Partial<ExecutionBudgets>): void {
    this.budgets = {
      ...this.budgets,
      ...newBudgets
    };
  }

  /**
   * Creates a child BudgetManager bounded by this manager's remaining budget
   * and optional per-dimension caps (never exceeding parent's remaining allowance).
   */
  public createChildBudgetManager(caps: Partial<ExecutionBudgets> = {}): BudgetManager {
    const current = this.getConsumption();
    const clamp = (parentMax: number | undefined, used: number, cap: number | undefined): number | undefined => {
      const remaining = parentMax !== undefined ? Math.max(0, parentMax - used) : undefined;
      if (remaining !== undefined && cap !== undefined) {
        return Math.min(remaining, cap);
      }
      return remaining ?? cap;
    };

    return new BudgetManager({
      budgets: {
        maxIterations: clamp(this.budgets.maxIterations, current.iterations, caps.maxIterations),
        maxToolCalls: clamp(this.budgets.maxToolCalls, current.toolCalls, caps.maxToolCalls),
        maxExecutionTimeSeconds: clamp(
          this.budgets.maxExecutionTimeSeconds,
          current.executionTimeSeconds,
          caps.maxExecutionTimeSeconds
        ),
        maxTokens: clamp(this.budgets.maxTokens, current.tokens, caps.maxTokens),
        maxFilesChanged: clamp(this.budgets.maxFilesChanged, current.filesChanged, caps.maxFilesChanged)
      }
    });
  }

  private updateElapsedTime(): void {
    const currentRunMs = Date.now() - this.startTimeMs;
    const totalMs = this.accumulatedTimeMs + currentRunMs;
    this.consumption.executionTimeSeconds = Math.floor(totalMs / 1000);
  }

  public isExceeded(): boolean {
    return this.checkBudget().exceeded;
  }

  /**
   * Check all budget dimensions against current consumption.
   */
  public checkBudget(): BudgetCheckResult {
    this.updateElapsedTime();

    // 1. Iterations
    if (
      this.budgets.maxIterations !== undefined &&
      this.consumption.iterations > this.budgets.maxIterations
    ) {
      return {
        exceeded: true,
        dimension: "maxIterations",
        limit: this.budgets.maxIterations,
        current: this.consumption.iterations,
        reason: `Maximum iteration limit reached (${this.consumption.iterations}/${this.budgets.maxIterations})`
      };
    }

    // 2. Tool Calls
    if (
      this.budgets.maxToolCalls !== undefined &&
      this.consumption.toolCalls > this.budgets.maxToolCalls
    ) {
      return {
        exceeded: true,
        dimension: "maxToolCalls",
        limit: this.budgets.maxToolCalls,
        current: this.consumption.toolCalls,
        reason: `Maximum tool call limit reached (${this.consumption.toolCalls}/${this.budgets.maxToolCalls})`
      };
    }

    // 3. Execution Time
    if (
      this.budgets.maxExecutionTimeSeconds !== undefined &&
      this.consumption.executionTimeSeconds > this.budgets.maxExecutionTimeSeconds
    ) {
      return {
        exceeded: true,
        dimension: "maxExecutionTimeSeconds",
        limit: this.budgets.maxExecutionTimeSeconds,
        current: this.consumption.executionTimeSeconds,
        reason: `Maximum execution time reached (${this.consumption.executionTimeSeconds}s/${this.budgets.maxExecutionTimeSeconds}s)`
      };
    }

    // 4. Tokens
    if (
      this.budgets.maxTokens !== undefined &&
      this.consumption.tokens > this.budgets.maxTokens
    ) {
      return {
        exceeded: true,
        dimension: "maxTokens",
        limit: this.budgets.maxTokens,
        current: this.consumption.tokens,
        reason: `Maximum token budget reached (${this.consumption.tokens}/${this.budgets.maxTokens})`
      };
    }

    // 5. Files Changed
    if (
      this.budgets.maxFilesChanged !== undefined &&
      this.consumption.filesChanged > this.budgets.maxFilesChanged
    ) {
      return {
        exceeded: true,
        dimension: "maxFilesChanged",
        limit: this.budgets.maxFilesChanged,
        current: this.consumption.filesChanged,
        reason: `Maximum files changed limit reached (${this.consumption.filesChanged}/${this.budgets.maxFilesChanged})`
      };
    }

    return { exceeded: false };
  }

  public recordIteration(): BudgetCheckResult {
    this.consumption.iterations++;
    return this.checkBudget();
  }

  public recordToolCall(count: number = 1): BudgetCheckResult {
    this.consumption.toolCalls += count;
    return this.checkBudget();
  }

  public recordTokens(count: number): BudgetCheckResult {
    this.consumption.tokens += count;
    return this.checkBudget();
  }

  public recordFilesChanged(count: number): BudgetCheckResult {
    this.consumption.filesChanged = count;
    return this.checkBudget();
  }

  /**
   * Pause time tracking (accumulates elapsed time)
   */
  public pause(): void {
    this.updateElapsedTime();
    this.accumulatedTimeMs = this.consumption.executionTimeSeconds * 1000;
  }

  /**
   * Resume time tracking
   */
  public resume(): void {
    this.startTimeMs = Date.now();
  }
}
