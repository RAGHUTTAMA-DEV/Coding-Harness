/**
 * Coding-Harness Long-Running Task Runtime Types
 * Specification Reference: Sections 23, 24, 25, 26, and Section 34 (Integration Tests 5 & 8).
 */

export type TaskState =
  | "CREATED"
  | "RUNNING"
  | "PAUSED"
  | "WAITING"
  | "RECOVERING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface ExecutionBudgets {
  /** Maximum number of model iterations/turns (default: 100) */
  maxIterations?: number;
  /** Maximum total tool invocations across all turns (default: 300) */
  maxToolCalls?: number;
  /** Maximum wall-clock execution time in seconds (default: 3600) */
  maxExecutionTimeSeconds?: number;
  /** Maximum cumulative tokens consumed (default: 200000) */
  maxTokens?: number;
  /** Maximum number of unique files modified (default: 100) */
  maxFilesChanged?: number;
}

export interface BudgetConsumption {
  iterations: number;
  toolCalls: number;
  executionTimeSeconds: number;
  tokens: number;
  filesChanged: number;
}

export interface BudgetCheckResult {
  exceeded: boolean;
  dimension?: keyof ExecutionBudgets;
  limit?: number;
  current?: number;
  reason?: string;
}

export interface StallTimeouts {
  /** Maximum time in ms waiting for a model response (default: 90000) */
  modelTimeoutMs?: number;
  /** Maximum time in ms executing a single tool (default: 60000) */
  toolTimeoutMs?: number;
  /** Maximum time in ms with zero progress/state changes (default: 180000) */
  noProgressTimeoutMs?: number;
  /** Alias for noProgressTimeoutMs */
  zeroProgressTimeoutMs?: number;
}

export interface StallStatus {
  stalled: boolean;
  reason?: "model_timeout" | "tool_timeout" | "no_progress" | "none";
  elapsedSinceActivityMs: number;
  message?: string;
}

export interface InFlightToolRecord {
  id: string;
  tool: string;
  effect?: "read" | "write" | "external";
  status: "started" | "completed" | "interrupted";
  startedAt: string;
  completedAt?: string;
}

export interface TaskRecord {
  schemaVersion?: number;
  runId: string;
  state: TaskState;
  task: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  currentIteration: number;
  budgets: ExecutionBudgets;
  consumption: BudgetConsumption;
  conversationHistory: any[];
  plan?: string[];
  filesChanged: string[];
  lastCheckpointId?: string;
  lastSnapshotId?: string;
  inFlightToolCalls?: InFlightToolRecord[];
  error?: string;
  stopReason?: string;
  metadata?: Record<string, any>;
}

export interface TaskRunnerEvents {
  onStateChange?: (newState: TaskState, record: TaskRecord) => void;
  onBudgetWarning?: (consumption: BudgetConsumption, budgets: ExecutionBudgets) => void;
  onBudgetExceeded?: (result: BudgetCheckResult, record: TaskRecord) => void;
  onStallDetected?: (status: StallStatus, record: TaskRecord) => void;
}
