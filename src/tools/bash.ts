import { Tool, ToolExecutionContext } from "./types";
import { LocalExecutionBackend } from "../sandbox/executionBackend";

const defaultBackend = new LocalExecutionBackend();

export const bashTool: Tool = {
  name: "run_command",
  description: "Execute a shell command on the host machine. Returns the stdout and stderr combined.",
  input_schema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "The command to run in the shell."
      }
    },
    required: ["command"]
  },
  isMutating: true,
  metadata: { effect: "external", concurrency: "serial", idempotent: false, timeoutMs: 60_000 },
  async run(args: { command: string }, context?: ToolExecutionContext): Promise<string> {
    const cwd = context?.cwd || process.cwd();
    const backend = context?.executionBackend || defaultBackend;

    const result = await backend.execute({
      command: args.command,
      cwd,
      timeoutMs: 60_000,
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
        ? `Command timed out after 60000ms.\nOutput:\n${result.output}`
        : "Command timed out after 60000ms.";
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
