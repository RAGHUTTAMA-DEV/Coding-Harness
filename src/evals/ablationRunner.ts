import { execFileSync } from "child_process";
import { EvalResult, EvalTask } from "./types";
import { EvalRunner, TaskAgentExecutionResult } from "./evalRunner";

export interface AblationFlags {
  repoMap?: boolean;
  compaction?: boolean;
  planning?: boolean;
  reviewer?: boolean;
  testSelection?: boolean;
  memory?: boolean;
  parallelWorkers?: boolean;
}

export interface BenchmarkRunConfig {
  id: string;
  provider: string;
  model: string;
  ablationName: string;
  flags: AblationFlags;
}

export interface BenchmarkAggregateMetrics {
  configId: string;
  provider: string;
  model: string;
  ablationName: string;
  flags: AblationFlags;
  harnessCommit: string;
  benchmarkVersion: string;
  totalTasks: number;
  passedTasks: number;
  successRate: number;
  medianDurationMs: number;
  p95DurationMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
  costPerSuccessfulTaskUsd: number | null;
}

export interface BenchmarkMatrixReport {
  generatedAt: string;
  harnessCommit: string;
  benchmarkVersion: string;
  dataset: string;
  summaries: BenchmarkAggregateMetrics[];
  results: Array<{ configId: string; taskId: string; passed: boolean; durationMs: number; tokens: number }>;
}

function getGitCommitShort(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return "unknown";
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export class AblationRunner {
  public async runMatrix(params: {
    dataset: string;
    benchmarkVersion: string;
    tasks: EvalTask[];
    configs: BenchmarkRunConfig[];
    executeTask: (
      cfg: BenchmarkRunConfig,
      workspaceDir: string,
      task: EvalTask
    ) => Promise<TaskAgentExecutionResult & { estimatedCostUsd?: number }>;
    runner?: EvalRunner;
  }): Promise<BenchmarkMatrixReport> {
    const runner = params.runner || new EvalRunner();
    const harnessCommit = getGitCommitShort();
    const summaries: BenchmarkAggregateMetrics[] = [];
    const flatResults: BenchmarkMatrixReport["results"] = [];

    for (const cfg of params.configs) {
      const taskResults: EvalResult[] = [];
      let totalCostUsd = 0;

      for (const task of params.tasks) {
        const res = await runner.runTask(task, async (workspaceDir, t) => {
          const execRes = await params.executeTask(cfg, workspaceDir, t);
          totalCostUsd += execRes.estimatedCostUsd ?? 0;
          return execRes;
        });
        taskResults.push(res);
        flatResults.push({
          configId: cfg.id,
          taskId: task.id,
          passed: res.passed,
          durationMs: res.metrics.durationMs,
          tokens: res.metrics.tokens
        });
      }

      const passedTasks = taskResults.filter((r) => r.passed).length;
      const durations = taskResults.map((r) => r.metrics.durationMs).sort((a, b) => a - b);
      const totalTokens = taskResults.reduce((sum, r) => sum + (r.metrics.tokens || 0), 0);

      summaries.push({
        configId: cfg.id,
        provider: cfg.provider,
        model: cfg.model,
        ablationName: cfg.ablationName,
        flags: cfg.flags,
        harnessCommit,
        benchmarkVersion: params.benchmarkVersion,
        totalTasks: taskResults.length,
        passedTasks,
        successRate: taskResults.length > 0 ? Number(((passedTasks / taskResults.length) * 100).toFixed(2)) : 0,
        medianDurationMs: percentile(durations, 50),
        p95DurationMs: percentile(durations, 95),
        totalTokens,
        estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
        costPerSuccessfulTaskUsd:
          passedTasks > 0 ? Number((totalCostUsd / passedTasks).toFixed(6)) : null
      });
    }

    return {
      generatedAt: new Date().toISOString(),
      harnessCommit,
      benchmarkVersion: params.benchmarkVersion,
      dataset: params.dataset,
      summaries,
      results: flatResults
    };
  }
}
