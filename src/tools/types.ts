import type { ChatModelClient } from "../client";
import type { PolicyEngine } from "../guardrails/policyEngine";
import type { SnapshotManager } from "../snapshots";
import type { BudgetManager } from "../runtime/budgetManager";

export interface SubAgentLifecycleEvent {
  type: "started" | "completed" | "failed" | "budget_exhausted";
  childId: string;
  parentId: string;
  depth: number;
  detail?: string;
}

export interface ToolContext {
  cwd: string;
  client: ChatModelClient;
  policyEngine?: PolicyEngine;
  snapshotManager?: SnapshotManager;
  budgetManager?: BudgetManager;
  abortSignal?: AbortSignal;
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

export interface Tool {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, any>;
    required?: string[];
  };
  isMutating: boolean;
  run(args: any, context?: ToolContext): Promise<string> | string;
}
