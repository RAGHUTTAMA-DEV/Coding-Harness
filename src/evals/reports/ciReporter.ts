import * as fs from "fs";
import * as path from "path";
import { BenchmarkMatrixReport } from "../ablationRunner";

export class CiBenchmarkReporter {
  public static formatMarkdown(report: BenchmarkMatrixReport): string {
    const lines: string[] = [
      `# Coding-Harness Benchmark Report`,
      ``,
      `- **Dataset:** \`${report.dataset}\` (v${report.benchmarkVersion})`,
      `- **Harness Commit:** \`${report.harnessCommit}\``,
      `- **Generated:** ${report.generatedAt}`,
      ``,
      `| Config | Provider / Model | Ablation | Pass | Success Rate | Median (ms) | p95 (ms) | Tokens | Est. Cost/Success |`,
      `|---|---|---|---:|---:|---:|---:|---:|---:|`
    ];

    for (const s of report.summaries) {
      const costStr = s.costPerSuccessfulTaskUsd !== null ? `$${s.costPerSuccessfulTaskUsd.toFixed(4)}` : "N/A";
      lines.push(
        `| ${s.configId} | ${s.provider}/${s.model} | ${s.ablationName} | ${s.passedTasks}/${s.totalTasks} | ${s.successRate}% | ${s.medianDurationMs} | ${s.p95DurationMs} | ${s.totalTokens} | ${costStr} |`
      );
    }

    return lines.join("\n") + "\n";
  }

  public static writeReports(
    report: BenchmarkMatrixReport,
    outputDir: string
  ): { jsonPath: string; markdownPath: string } {
    const absDir = path.resolve(outputDir);
    fs.mkdirSync(absDir, { recursive: true });
    const jsonPath = path.join(absDir, "ci-benchmark-report.json");
    const markdownPath = path.join(absDir, "ci-benchmark-report.md");

    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf-8");
    fs.writeFileSync(markdownPath, this.formatMarkdown(report), "utf-8");

    return { jsonPath, markdownPath };
  }
}
