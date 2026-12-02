import type { ChatModelClient } from "../client";
import type { PolicyEngine } from "../guardrails/policyEngine";
import type { SnapshotManager } from "../snapshots";
import type { BudgetManager } from "../runtime/budgetManager";
import type { ExecutionBackend } from "../sandbox/executionBackend";
import type { BackgroundJobManager } from "../runtime/backgroundJobs";

export interface SubAgentLifecycleEvent {
  type: "started" | "completed" | "failed" | "budget_exhausted";
  childId: string;
  parentId: string;
  depth: number;
  detail?: string;
}

export interface FileReadState {
  path: string;
  readAt: number;
  mtimeMs?: number;
  size?: number;
  contentHash?: string;
}

export interface ToolExecutionContext {
  runId: string;
  cwd: string;
  client: ChatModelClient;
  policyEngine?: PolicyEngine;
  snapshotManager?: SnapshotManager;
  budgetManager?: BudgetManager;
  executionBackend?: ExecutionBackend;
  backgroundJobManager?: BackgroundJobManager;
  abortSignal?: AbortSignal;
  readFiles?: Map<string, FileReadState>;
  changedFiles?: Set<string>;
  preExistingDirtyFiles?: Set<string>;
  emitEvent?: (event: Record<string, any>) => void;
  agentId: string;
  parentAgentId?: string;
  delegationDepth: number;
  maxDelegationDepth: number;
  maxIterations?: number;
  autoConfirm?: boolean;
  headless?: boolean;
  allowedTools?: string[];
  onSubAgentEvent?: (event: SubAgentLifecycleEvent) => void;
}

export type ToolContext = ToolExecutionContext;

export interface ToolMetadata {
  effect: "read" | "write" | "external";
  concurrency: "parallel" | "serial";
  idempotent: boolean;
  timeoutMs?: number;
  requiresApproval?: boolean;
}

export interface Tool<TArgs = any, TResult = string> {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, any>;
    required?: string[];
  };
  isMutating: boolean;
  metadata?: ToolMetadata;
  run(args: TArgs, context?: ToolExecutionContext): Promise<TResult> | TResult;
}
