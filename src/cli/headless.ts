#!/usr/bin/env bun
import * as fs from "fs";
import * as path from "path";
import { GeminiClient, OllamaClient } from "../client";
import { Agent } from "../agent";
import { McpServerRegistry } from "../mcp/serverRegistry";
import { McpManager } from "../mcp/manager";
import { PolicyEngine } from "../guardrails/policyEngine";
import { TaskRunner, TaskStore } from "../runtime";

// 1. Redirect console output to stderr to keep stdout 100% clean for JSON output
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = console.error;

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const contents = fs.readFileSync(filePath, "utf-8");
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && !process.env[key]) {
      process.env[key] = value;
    }
  }
}

async function buildAgent(resolvedCwd: string, maxIterations?: number): Promise<{ agent: Agent; client: any }> {
  const harnessRoot = path.resolve(import.meta.dir, "../..");
  loadEnvFile(path.resolve(harnessRoot, "src", ".env"));
  loadEnvFile(path.resolve(harnessRoot, ".env"));
  loadEnvFile(path.resolve(resolvedCwd, "src", ".env"));
  loadEnvFile(path.resolve(resolvedCwd, ".env"));

  const ollamaUrl = "http://127.0.0.1:11434/api/chat";
  const availableModels = [
    {
      label: "Ollama: qwen3:14b",
      buildClient: () => new OllamaClient(ollamaUrl, "qwen3:14b")
    },
    {
      label: "Ollama: qwen3:8b",
      buildClient: () => new OllamaClient(ollamaUrl, "qwen3:8b")
    },
    {
      label: "Ollama: llama3.1:8b",
      buildClient: () => new OllamaClient(ollamaUrl, "llama3.1:8b")
    },
    {
      label: "Gemini: gemini-1.5-flash",
      buildClient: () => new GeminiClient({ model: "gemini-1.5-flash" })
    },
    {
      label: "Gemini: gemini-2.5-flash",
      buildClient: () => new GeminiClient({ model: "gemini-2.5-flash" })
    },
    {
      label: "Gemini: gemini-3.1-flash-lite",
      buildClient: () => new GeminiClient({ model: "gemini-3.1-flash-lite" })
    }
  ];

  let activeModelLabel = "";
  try {
    const savedModelPath = path.resolve(harnessRoot, ".sessions", "active_model.txt");
    if (fs.existsSync(savedModelPath)) {
      activeModelLabel = fs.readFileSync(savedModelPath, "utf-8").trim();
    }
  } catch {
    // Ignore loading error
  }

  let activeClient;
  if (activeModelLabel) {
    const matched = availableModels.find(m => m.label === activeModelLabel);
    if (matched) {
      activeClient = matched.buildClient();
    }
  }

  if (!activeClient) {
    if (process.env.GEMINI_API_KEY) {
      activeClient = new GeminiClient({ model: "gemini-1.5-flash" });
    } else {
      activeClient = new OllamaClient(ollamaUrl, "qwen3:14b");
    }
  }

  const mcpConfigCandidates = [
    path.resolve(resolvedCwd, ".mcp.json"),
    path.resolve(harnessRoot, ".mcp.json")
  ];
  const mcpConfigPath = mcpConfigCandidates.find(p => fs.existsSync(p));
  const mcpRegistry = new McpServerRegistry([], mcpConfigPath);
  if (mcpConfigPath) {
    mcpRegistry.loadFromFile();
  }

  const policyEngine = new PolicyEngine();
  const mcpManager = new McpManager({
    registry: mcpRegistry,
    policyEngine,
    getGuardrailContext: () => ({
      workspaceDir: resolvedCwd,
      autoConfirm: true
    })
  });

  const enabledServers = mcpRegistry.getEnabledServers();
  if (enabledServers.length > 0) {
    try {
      const { connected } = await mcpManager.connectAll();
      if (connected.length > 0) {
        await mcpManager.discoverAllTools();
        mcpManager.registerToolsWithHarness();
      }
    } catch {
      // Continue even if an optional MCP server fails
    }
  }

  const agent = new Agent({
    client: activeClient,
    cwd: resolvedCwd,
    headless: true,
    autoConfirm: true,
    maxIterations: maxIterations ?? 30,
    tokenThreshold: 8000,
    policyEngine,
    mcpManager
  });

  return { agent, client: activeClient };
}

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === "mcp") {
    const { spawnSync } = await import("child_process");
    const mcpCliPath = path.resolve(import.meta.dir, "mcp.ts");
    const res = spawnSync("bun", ["run", mcpCliPath, ...args.slice(1)], {
      stdio: "inherit"
    });
    process.exit(res.status ?? 0);
  }

  if (args[0] === "snapshot" || args[0] === "checkpoint") {
    const { spawnSync } = await import("child_process");
    const snapshotCliPath = path.resolve(import.meta.dir, "snapshot.ts");
    const res = spawnSync("bun", ["run", snapshotCliPath, ...args], {
      stdio: "inherit"
    });
    process.exit(res.status ?? 0);
  }

  if (args[0] === "status") {
    const runId = args[1];
    if (!runId) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: "Missing runId. Usage: harness status <run-id>" }, null, 2) + "\n"
      );
      process.exit(1);
    }
    let targetCwd = process.cwd();
    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--cwd" && i + 1 < args.length) {
        targetCwd = path.resolve(args[i + 1]);
      }
    }
    const taskStore = new TaskStore(targetCwd);
    const task = taskStore.getTask(runId);
    if (!task) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: `Task '${runId}' not found.` }, null, 2) + "\n"
      );
      process.exit(1);
    }
    const output = {
      status: "success",
      runId: task.runId,
      state: task.state,
      iterations: task.consumption.iterations,
      tokens: task.consumption.tokens,
      filesChanged: task.filesChanged,
      elapsedTimeSeconds: task.consumption.executionTimeSeconds ?? 0,
      lastHeartbeat: task.updatedAt,
      stopReason: task.stopReason || null,
      task: task.task
    };
    process.stdout.write(JSON.stringify(output, null, 2) + "\n");
    process.exit(0);
  }

  if (args[0] === "pause") {
    const runId = args[1];
    if (!runId) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: "Missing runId. Usage: harness pause <run-id>" }, null, 2) + "\n"
      );
      process.exit(1);
    }
    let targetCwd = process.cwd();
    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--cwd" && i + 1 < args.length) {
        targetCwd = path.resolve(args[i + 1]);
      }
    }
    const taskStore = new TaskStore(targetCwd);
    const task = taskStore.getTask(runId);
    if (!task) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: `Task '${runId}' not found.` }, null, 2) + "\n"
      );
      process.exit(1);
    }
    task.state = "PAUSED";
    task.stopReason = "Paused via CLI";
    task.updatedAt = new Date().toISOString();
    taskStore.saveTask(task);
    process.stdout.write(
      JSON.stringify({ status: "success", message: `Task '${runId}' paused.`, state: task.state }, null, 2) + "\n"
    );
    process.exit(0);
  }

  if (args[0] === "cancel") {
    const runId = args[1];
    if (!runId) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: "Missing runId. Usage: harness cancel <run-id>" }, null, 2) + "\n"
      );
      process.exit(1);
    }
    let targetCwd = process.cwd();
    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--cwd" && i + 1 < args.length) {
        targetCwd = path.resolve(args[i + 1]);
      }
    }
    const taskStore = new TaskStore(targetCwd);
    const task = taskStore.getTask(runId);
    if (!task) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: `Task '${runId}' not found.` }, null, 2) + "\n"
      );
      process.exit(1);
    }
    task.state = "CANCELLED";
    task.stopReason = "Cancelled via CLI";
    task.updatedAt = new Date().toISOString();
    taskStore.saveTask(task);
    process.stdout.write(
      JSON.stringify({ status: "success", message: `Task '${runId}' cancelled.`, state: task.state }, null, 2) + "\n"
    );
    process.exit(0);
  }

  if (args[0] === "resume") {
    const runId = args[1];
    if (!runId) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: "Missing runId. Usage: harness resume <run-id> [options]" }, null, 2) + "\n"
      );
      process.exit(1);
    }
    let targetCwd = process.cwd();
    let maxIterations: number | undefined;
    let timeoutSec: number | undefined;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--cwd" && i + 1 < args.length) {
        targetCwd = path.resolve(args[i + 1]);
        i++;
      } else if (args[i] === "--max-iterations" && i + 1 < args.length) {
        maxIterations = parseInt(args[i + 1], 10);
        i++;
      } else if (args[i] === "--timeout" && i + 1 < args.length) {
        timeoutSec = parseInt(args[i + 1], 10);
        i++;
      }
    }

    const taskStore = new TaskStore(targetCwd);
    const task = taskStore.getTask(runId);
    if (!task) {
      process.stdout.write(
        JSON.stringify({ status: "failed", error: `Task '${runId}' not found.` }, null, 2) + "\n"
      );
      process.exit(1);
    }
    if (task.cwd && fs.existsSync(task.cwd)) {
      targetCwd = path.resolve(task.cwd);
    }
    process.chdir(targetCwd);

    const { agent } = await buildAgent(
      targetCwd,
      maxIterations ?? (task.budgets.maxIterations ? task.budgets.maxIterations + 15 : 30)
    );
    const runner = new TaskRunner({ workspaceDir: targetCwd, taskStore });

    const additionalBudgets: any = {};
    if (maxIterations) additionalBudgets.maxIterations = maxIterations;
    if (timeoutSec) additionalBudgets.maxExecutionTimeSeconds = timeoutSec;

    const record = await runner.resumeTask(runId, {
      agent,
      additionalBudgets: Object.keys(additionalBudgets).length > 0 ? additionalBudgets : undefined
    });

    const result = {
      status: record.state === "COMPLETED" ? "success" : record.state.toLowerCase(),
      runId: record.runId,
      output: record.stopReason || `Resumed task ended in state ${record.state}`,
      filesChanged: record.filesChanged
    };
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.exit(record.state === "FAILED" ? 1 : 0);
  }

  if (args.includes("--help") || args.includes("-h")) {
    const helpMessage = `
CODING-HARNESS (v1.2) - Headless Mode CLI

Usage:
  harness --task "<task-description>" --cwd <repo-path> [options]
  harness status <run-id> [--cwd <path>]
  harness pause <run-id> [--cwd <path>]
  harness resume <run-id> [--cwd <path>] [--max-iterations <n>] [--timeout <sec>]
  harness cancel <run-id> [--cwd <path>]
  harness snapshot <create|list|restore|diff|delete> [options]
  harness checkpoint <create|list|restore> [options]
  harness mcp <list|tools|add|remove|test> [options]

Required Options for Task Execution:
  --task "<description>"  Clear description of the coding task to perform.
  --cwd <path>            Absolute path to the target repository/project directory.

Optional Options:
  --trace-id <id>         Trace ID / Run ID for runtime state persistence & observability.
  --max-iterations <num>  Maximum number of agent iterations (default: 30).
  --timeout <sec>         Execution timeout in seconds.
  -h, --help              Show help message.
`;
    process.stdout.write(helpMessage + "\n");
    process.exit(0);
  }

  let task: string | undefined;
  let cwd: string | undefined;
  let traceId: string | undefined;
  let maxIterations: number | undefined;
  let timeoutSec: number | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--task" && i + 1 < args.length) {
      task = args[i + 1];
      i++;
    } else if (args[i] === "--cwd" && i + 1 < args.length) {
      cwd = args[i + 1];
      i++;
    } else if (args[i] === "--trace-id" && i + 1 < args.length) {
      traceId = args[i + 1];
      i++;
    } else if (args[i] === "--max-iterations" && i + 1 < args.length) {
      maxIterations = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--timeout" && i + 1 < args.length) {
      timeoutSec = parseInt(args[i + 1], 10);
      i++;
    }
  }

  if (!task || !cwd) {
    process.stdout.write(
      JSON.stringify(
        {
          status: "failed",
          output: "",
          filesChanged: [],
          error: "Missing required arguments: --task and --cwd must be specified."
        },
        null,
        2
      ) + "\n"
    );
    process.exit(1);
  }

  const resolvedCwd = path.resolve(cwd);
  if (!fs.existsSync(resolvedCwd)) {
    try {
      fs.mkdirSync(resolvedCwd, { recursive: true });
    } catch (err: any) {
      process.stdout.write(
        JSON.stringify(
          {
            status: "failed",
            output: "",
            filesChanged: [],
            error: `Target working directory does not exist and could not be created: ${resolvedCwd} (${err.message})`
          },
          null,
          2
        ) + "\n"
      );
      process.exit(1);
    }
  }

  process.chdir(resolvedCwd);

  const { agent } = await buildAgent(resolvedCwd, maxIterations);

  const runner = new TaskRunner({
    workspaceDir: resolvedCwd,
    budgets: {
      maxIterations: maxIterations ?? 30,
      maxExecutionTimeSeconds: timeoutSec
    }
  });

  try {
    const record = await runner.startTask({
      runId: traceId,
      agent,
      task
    });

    const result = {
      status: record.state === "COMPLETED" ? "success" : record.state.toLowerCase(),
      runId: record.runId,
      output: record.stopReason || "Task completed successfully",
      filesChanged: record.filesChanged
    };

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.exit(record.state === "FAILED" ? 1 : 0);
  } catch (err: any) {
    const result = {
      status: "failed",
      runId: traceId,
      output: "",
      filesChanged: agent.getFilesChanged(),
      error: err.message
    };

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.exit(1);
  }
}

main().catch((err) => {
  process.stdout.write(
    JSON.stringify(
      {
        status: "failed",
        output: "",
        filesChanged: [],
        error: `Fatal error in headless run: ${err.message}`
      },
      null,
      2
    ) + "\n"
  );
  process.exit(1);
});
