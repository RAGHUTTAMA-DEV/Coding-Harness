import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import * as os from "os";
import { BudgetManager } from "../runtime/budgetManager";
import { EventBus, JsonlEventSink } from "../observability/eventBus";
import { RunReplayer } from "../observability/replay";
import { ProjectMemory } from "../memory/projectMemory";
import { memoryReadTool, memoryWriteTool, memoryDeleteTool } from "../tools/memory";
import { TaskLoader } from "../evals/taskLoader";
import { AblationRunner } from "../evals/ablationRunner";
import { CiBenchmarkReporter } from "../evals/reports/ciReporter";
import { ToolExecutionContext } from "../tools/types";

describe("Phase 5: Measurement & Advanced Capabilities", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "harness-phase5-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("1. BudgetManager tracks per-model tokens, cache tokens, latency, and enforces maxCostUsd", () => {
    const bm = new BudgetManager({
      budgets: { maxIterations: 10, maxCostUsd: 0.02 }
    });

    bm.recordIteration();
    bm.recordModelUsage({
      provider: "anthropic",
      model: "claude-sonnet-4-20250514",
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 200,
      latencyMs: 320,
      firstTokenMs: 110
    });
    bm.recordToolCall(45);

    const snap = bm.getSnapshot();
    expect(snap.costIsEstimate).toBe(true);
    expect(snap.estimatedCostUsd).toBeGreaterThan(0);
    expect(snap.toolDurationMs).toBe(45);
    expect(bm.isExceeded()).toBe(false);

    // Exceed maxCostUsd
    bm.recordModelUsage({
      provider: "anthropic",
      model: "claude-sonnet-4-20250514",
      inputTokens: 5000,
      outputTokens: 1000
    });
    const check = bm.checkBudget();
    expect(check.exceeded).toBe(true);
    expect(check.dimension).toBe("maxCostUsd");
  });

  test("2. EventBus writes redacted JSONL and RunReplayer reconstructs timeline without side effects", () => {
    const sink = new JsonlEventSink(tempDir);
    const bus = new EventBus({ sink });

    bus.emit({ type: "run.started", runId: "run_1", task: "Fix bug", cwd: tempDir });
    bus.emit({ type: "model.request", runId: "run_1", model: "gemini-2.5-flash", messageCount: 2 });
    bus.emit({
      type: "tool.started",
      runId: "run_1",
      tool: "read_file",
      toolCallId: "tc_1",
      argsSummary: "sk-1234567890abcdef1234567890abcdef"
    });
    bus.emit({
      type: "tool.completed",
      runId: "run_1",
      tool: "read_file",
      toolCallId: "tc_1",
      success: true,
      durationMs: 12
    });
    bus.emit({ type: "guardrail.checked", runId: "run_1", tool: "edit_file", decision: "ALLOW", risk: "LOW" });
    bus.emit({ type: "run.completed", runId: "run_1", filesChanged: 1, totalTokens: 500 });

    const replayer = new RunReplayer(tempDir);
    expect(replayer.listRuns()).toContain("run_1");

    const timeline = replayer.replay("run_1");
    expect(timeline.replayMode).toBe("inspection_only");
    expect(timeline.status).toBe("completed");
    expect(timeline.modelRequests.length).toBe(1);
    expect(timeline.toolOutcomes.length).toBe(1);
    expect(timeline.toolOutcomes[0].success).toBe(true);
    expect(timeline.approvals.length).toBe(1);

    // Secret in argsSummary must be redacted on disk
    const rawJsonl = fsSync.readFileSync(sink.getEventFilePath("run_1"), "utf-8");
    expect(rawJsonl).not.toContain("sk-1234567890abcdef1234567890abcdef");
  });

  test("3. ProjectMemory stores, revalidates staleness, rejects secrets, and exposes CRUD tools", async () => {
    await fs.writeFile(path.join(tempDir, "README.md"), "hello", "utf-8");
    const ctx: ToolExecutionContext = {
      runId: "mem-test",
      cwd: tempDir,
      client: {} as any,
      agentId: "a1",
      delegationDepth: 0,
      maxDelegationDepth: 2
    };

    const writeRes = JSON.parse(
      await memoryWriteTool.run(
        {
          id: "fact-1",
          category: "commands",
          fact: "Run tests with bun test",
          source: "README.md",
          referencedFiles: ["README.md"]
        },
        ctx
      )
    );
    expect(writeRes.saved.id).toBe("fact-1");

    // Reject secrets
    const secretRes = await memoryWriteTool.run(
      {
        category: "pitfalls",
        fact: "Use key sk-1234567890abcdef1234567890abcdef",
        source: "manual"
      },
      ctx
    );
    expect(secretRes).toContain("Error saving memory");

    // Delete referenced file -> revalidation marks fact stale
    await fs.unlink(path.join(tempDir, "README.md"));
    const readRes = JSON.parse(await memoryReadTool.run({ revalidate: true }, ctx));
    expect(readRes.revalidation.staleCount).toBe(1);
    expect(readRes.facts[0].stale).toBe(true);

    const delRes = JSON.parse(await memoryDeleteTool.run({ id: "fact-1" }, ctx));
    expect(delRes.deleted).toBe(true);
  });

  test("4. Benchmark dataset coding-harness-v1 contains 30 discoverable tasks", () => {
    const loader = new TaskLoader(path.resolve("evals/datasets"));
    const tasks = loader.loadDataset("coding-harness-v1");
    expect(tasks.length).toBe(30);
    expect(tasks.some((t) => t.category === "bug-fix")).toBe(true);
    expect(tasks.some((t) => t.category === "security")).toBe(true);
  });

  test("5. AblationRunner and CiBenchmarkReporter generate multi-model comparison reports", async () => {
    const loader = new TaskLoader(path.resolve("evals/datasets"));
    const tasks = loader.loadDataset("coding-harness-v1").slice(0, 2);

    const ablation = new AblationRunner();
    const matrix = await ablation.runMatrix({
      dataset: "coding-harness-v1",
      benchmarkVersion: "1.0.0",
      tasks,
      configs: [
        {
          id: "gemini-with-repomap",
          provider: "gemini",
          model: "gemini-2.5-flash",
          ablationName: "repoMap=on",
          flags: { repoMap: true }
        },
        {
          id: "ollama-baseline",
          provider: "ollama",
          model: "qwen3:14b",
          ablationName: "baseline",
          flags: { repoMap: false }
        }
      ],
      executeTask: async (_cfg, workspaceDir, task) => {
        for (const req of task.constraints.requiredPaths || []) {
          const p = path.join(workspaceDir, req);
          fsSync.mkdirSync(path.dirname(p), { recursive: true });
          fsSync.writeFileSync(p, "export const chunkArray = (arr: any[], size: number) => { if (size <= 0) throw new Error('bad'); const res = []; for (let i=0;i<arr.length;i+=size) res.push(arr.slice(i,i+size)); return res; };", "utf-8");
        }
        return {
          output: "done",
          filesChanged: task.constraints.requiredPaths || [],
          metrics: { iterations: 2, toolCalls: 3, tokens: 400, durationMs: 25, filesChanged: 1 },
          estimatedCostUsd: 0.001
        };
      }
    });

    expect(matrix.summaries.length).toBe(2);
    const paths = CiBenchmarkReporter.writeReports(matrix, tempDir);
    expect(fsSync.existsSync(paths.jsonPath)).toBe(true);
    expect(fsSync.existsSync(paths.markdownPath)).toBe(true);
    const md = fsSync.readFileSync(paths.markdownPath, "utf-8");
    expect(md).toContain("Coding-Harness Benchmark Report");
    expect(md).toContain("gemini-with-repomap");
  });
});
