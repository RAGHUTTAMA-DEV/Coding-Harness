import { Tool, ToolExecutionContext } from "./types";
import { LocalExecutionBackend } from "../sandbox/executionBackend";
import { defaultBackgroundJobManager } from "../runtime/backgroundJobs";

const defaultBackend = new LocalExecutionBackend();

export const bashTool: Tool = {
  name: "run_command",
  description:
    "Execute a shell command on the host machine. Supports foreground mode (default, returns stdout/stderr) or background mode (returns a stable jobId for use with job_status, job_output, and job_kill).",
  input_schema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "The command to run in the shell."
      },
      background: {
        type: "boolean",
        description: "If true, start the command in the background and return a jobId immediately."
      },
      timeoutMs: {
        type: "integer",
        description: "Optional timeout in milliseconds (default 60000 for foreground, 0/unlimited for background)."
      }
    },
    required: ["command"]
  },
  isMutating: true,
  metadata: { effect: "external", concurrency: "serial", idempotent: false, timeoutMs: 60_000 },
  async run(
    args: { command: string; background?: boolean; timeoutMs?: number },
    context?: ToolExecutionContext
  ): Promise<string> {
    const cwd = context?.cwd || process.cwd();
    const backend = context?.executionBackend || defaultBackend;

    if (args.background) {
      const jobManager = context?.backgroundJobManager || defaultBackgroundJobManager;
      const status = await jobManager.startJob({
        runId: context?.runId || "default",
        cwd,
        command: args.command,
        backend,
        timeoutMs: args.timeoutMs,
        signal: context?.abortSignal
      });
      return JSON.stringify(
        {
          status: "started",
          jobId: status.jobId,
          pid: status.pid,
          state: status.state,
          cwd: status.cwd,
          command: status.command
        },
        null,
        2
      );
    }

    const timeoutMs = args.timeoutMs ?? 60_000;
    const result = await backend.execute({
      command: args.command,
      cwd,
      timeoutMs,
      maxOutputChars: 10_000,
      signal: context?.abortSignal
    });

    if (result.aborted) {
      return result.output.trim()
        ? `Command aborted.\nOutput:\n${result.output}`
        : "Command aborted.";
    }

    if (result.timedOut) {
      return result.output.trim()
        ? `Command timed out after ${timeoutMs}ms.\nOutput:\n${result.output}`
        : `Command timed out after ${timeoutMs}ms.`;
    }

    if (result.output.trim() === "") {
      if (result.exitCode && result.exitCode !== 0) {
        return `Command failed with exit code ${result.exitCode}. No output printed.`;
      }
      return "Command completed successfully with no output.";
    }

    if (result.exitCode && result.exitCode !== 0) {
      return `Command failed with exit code ${result.exitCode}.\nOutput:\n${result.output}`;
    }

    return `Command completed successfully.\nOutput:\n${result.output}`;
  }
};
