import { Tool, ToolContext } from "./types";
import { activeClient } from "./activeClient";
import { BudgetManager } from "../runtime/budgetManager";

export const subAgentTool: Tool = {
  name: "dispatch_subagent",
  description: "Spin up an isolated sub-agent context for a narrow research, search, or code-exploration task. This sub-agent is read-only, has no mutation permissions, and runs in the background. It returns the final answer or summary of its research.",
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "The specific query, question, or research task for the sub-agent to answer."
      }
    },
    required: ["query"]
  },
  isMutating: false,
  async run(args: { query: string }, context?: ToolContext): Promise<string> {
    const client = context?.client || activeClient;
    if (!client) {
      return "Error: No active chat model client is set in the harness.";
    }

    const parentDepth = context?.delegationDepth ?? 0;
    const maxDepth = context?.maxDelegationDepth ?? 2;
    const nextDepth = parentDepth + 1;

    if (nextDepth > maxDepth) {
      return `Error: Maximum sub-agent delegation depth (${maxDepth}) exceeded.`;
    }

    if (context?.abortSignal?.aborted) {
      return "Error: Sub-agent cancelled because parent execution was aborted.";
    }

    const childId = `subagent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const parentId = context?.agentId || "root";

    try {
      // Dynamic import to break circular dependency: Agent -> tools/index -> subagent -> Agent
      const { Agent } = await import("../agent");

      const childBudgetManager = context?.budgetManager
        ? context.budgetManager.createChildBudgetManager({
            maxIterations: 15,
            maxToolCalls: 40,
            maxFilesChanged: 0
          })
        : new BudgetManager({
            budgets: {
              maxIterations: context?.maxIterations ?? 15,
              maxToolCalls: 40,
              maxFilesChanged: 0
            }
          });

      const subAgent = new Agent({
        client,
        isSubAgent: true,
        cwd: context?.cwd,
        policyEngine: context?.policyEngine,
        snapshotManager: context?.snapshotManager,
        budgetManager: childBudgetManager,
        maxIterations: Math.min(context?.maxIterations ?? 15, childBudgetManager.getBudgets().maxIterations ?? 15),
        autoConfirm: context?.autoConfirm ?? false,
        headless: context?.headless ?? true,
        enableVerification: false,
        delegationDepth: nextDepth,
        maxDelegationDepth: maxDepth,
        agentId: childId,
        parentAgentId: parentId,
        allowedTools: context?.allowedTools
      });

      context?.onSubAgentEvent?.({
        type: "started",
        childId,
        parentId,
        depth: nextDepth,
        detail: args.query.slice(0, 120)
      });

      if (!context?.headless) {
        console.log(`\n\x1b[90m┌─── [Sub-agent Spawned (${childId})] ────────────────────────────────┐\x1b[0m`);
        console.log(`\x1b[90m│ Query: \x1b[36m${args.query}\x1b[90m\x1b[0m`);
        console.log(`\x1b[90m└───────────────────────────────────────────────────────────────────┘\x1b[0m`);
      }

      const response = await subAgent.run(
        args.query,
        {
          onToolCall: (toolCall) => {
            if (!context?.headless) {
              console.log(`\x1b[90m[Sub-agent] Researching via tool: \x1b[1m\x1b[36m${toolCall.function.name}\x1b[0m...`);
            }
          },
          onToolResult: (toolCall, result) => {
            if (!context?.headless) {
              console.log(`\x1b[90m[Sub-agent] Tool \x1b[32m${toolCall.function.name}\x1b[90m returned ${result.length} characters.\x1b[0m`);
            }
          }
        },
        { signal: context?.abortSignal }
      );

      if (childBudgetManager.isExceeded()) {
        const reason = childBudgetManager.checkBudget().reason || "Child budget exhausted";
        context?.onSubAgentEvent?.({
          type: "budget_exhausted",
          childId,
          parentId,
          depth: nextDepth,
          detail: reason
        });
      } else {
        context?.onSubAgentEvent?.({
          type: "completed",
          childId,
          parentId,
          depth: nextDepth
        });
      }

      if (!context?.headless) {
        console.log(`\x1b[90m┌─── [Sub-agent Completed] ─────────────────────────────────────────┐\x1b[0m`);
        console.log(`\x1b[90m│ Findings returned successfully.\x1b[0m`);
        console.log(`\x1b[90m└───────────────────────────────────────────────────────────────────┘\x1b[0m\n`);
      }

      return response;
    } catch (err: any) {
      context?.onSubAgentEvent?.({
        type: "failed",
        childId,
        parentId,
        depth: nextDepth,
        detail: err?.message || String(err)
      });
      return `Error executing sub-agent: ${err.message}`;
    }
  }
};
