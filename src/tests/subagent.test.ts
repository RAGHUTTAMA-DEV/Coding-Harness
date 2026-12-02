import { expect, test, describe } from "bun:test";
import { subAgentTool } from "../tools/subagent";
import { BudgetManager } from "../runtime/budgetManager";
import { PolicyEngine } from "../guardrails/policyEngine";
import { ChatModelClient, ToolContext } from "../tools/types";

describe("Sub-agent limits, budgets, and policy inheritance", () => {
  test("blocks delegation beyond maxDelegationDepth", async () => {
    const mockClient = {
      async chatStream() {
        return { role: "assistant" as const, content: "ok" };
      }
    };

    const result = await subAgentTool.run(
      { query: "inspect codebase" },
      {
        cwd: process.cwd(),
        client: mockClient as any,
        agentId: "child_2",
        delegationDepth: 2,
        maxDelegationDepth: 2
      }
    );

    expect(result).toContain("Maximum sub-agent delegation depth (2) exceeded");
  });

  test("child BudgetManager is clamped by parent remaining budget", () => {
    const parent = new BudgetManager({
      budgets: { maxIterations: 10, maxToolCalls: 20, maxTokens: 5000 }
    });
    parent.recordIteration(); // 1 used -> 9 remaining
    parent.recordIteration(); // 2 used -> 8 remaining
    parent.recordToolCall(15); // 15 used -> 5 remaining

    const child = parent.createChildBudgetManager({
      maxIterations: 15,
      maxToolCalls: 40,
      maxFilesChanged: 0
    });

    const childBudgets = child.getBudgets();
    expect(childBudgets.maxIterations).toBe(8);
    expect(childBudgets.maxToolCalls).toBe(5);
    expect(childBudgets.maxFilesChanged).toBe(0);
  });

  test("sub-agent cancels when parent AbortSignal aborts and emits lifecycle events", async () => {
    const controller = new AbortController();
    const events: string[] = [];

    const hangingClient = {
      async chatStream(_msgs: any, _tools: any, _onChunk: any, options?: { signal?: AbortSignal }) {
        return new Promise((_resolve, reject) => {
          if (options?.signal?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
            return;
          }
          options?.signal?.addEventListener("abort", () => {
            const err = new Error("Parent cancelled");
            err.name = "AbortError";
            reject(err);
          });
        });
      }
    };

    setTimeout(() => controller.abort(), 30);

    const result = await subAgentTool.run(
      { query: "hang forever" },
      {
        cwd: process.cwd(),
        client: hangingClient as any,
        agentId: "parent_1",
        delegationDepth: 0,
        maxDelegationDepth: 2,
        headless: true,
        abortSignal: controller.signal,
        policyEngine: new PolicyEngine(),
        onSubAgentEvent: (e) => events.push(e.type)
      }
    );

    expect(result).toContain("Error executing sub-agent");
    expect(events).toContain("started");
    expect(events).toContain("failed");
  });
});
