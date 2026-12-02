import { Tool, ToolExecutionContext } from "./types";
import { defaultBackgroundJobManager } from "../runtime/backgroundJobs";

export const jobStatusTool: Tool = {
  name: "job_status",
  description:
    "Check the status of a background shell job by jobId, or list all background jobs if jobId is omitted.",
  input_schema: {
    type: "object",
    properties: {
      jobId: {
        type: "string",
        description: "The background job ID returned by run_command(background: true). Omit to list all jobs."
      }
    }
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(args: { jobId?: string }, context?: ToolExecutionContext): string {
    const jobManager = context?.backgroundJobManager || defaultBackgroundJobManager;

    if (!args.jobId) {
      const jobs = jobManager.listJobs(context?.runId);
      return JSON.stringify({ jobs }, null, 2);
    }

    const status = jobManager.getStatus(args.jobId);
    if (!status) {
      return `Error: Background job '${args.jobId}' not found.`;
    }
    return JSON.stringify(status, null, 2);
  }
};

export const jobOutputTool: Tool = {
  name: "job_output",
  description:
    "Read stdout/stderr output from a background shell job with optional stream selection and pagination (offset, limit).",
  input_schema: {
    type: "object",
    properties: {
      jobId: {
        type: "string",
        description: "The background job ID."
      },
      stream: {
        type: "string",
        enum: ["combined", "stdout", "stderr"],
        description: "Which output stream to read (default: combined)."
      },
      offset: {
        type: "integer",
        description: "Character offset to start reading from (default: 0)."
      },
      limit: {
        type: "integer",
        description: "Maximum characters to return (default: 8000, max: 32000)."
      }
    },
    required: ["jobId"]
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(
    args: { jobId: string; stream?: "combined" | "stdout" | "stderr"; offset?: number; limit?: number },
    context?: ToolExecutionContext
  ): string {
    const jobManager = context?.backgroundJobManager || defaultBackgroundJobManager;
    const res = jobManager.getOutput(args.jobId, {
      stream: args.stream,
      offset: args.offset,
      limit: args.limit
    });

    if (!res.found) {
      return `Error: Background job '${args.jobId}' not found.`;
    }

    return JSON.stringify(
      {
        jobId: res.status.jobId,
        state: res.status.state,
        exitCode: res.status.exitCode,
        offset: res.offset,
        nextOffset: res.nextOffset,
        totalLength: res.totalLength,
        hasMore: res.hasMore,
        output: res.text
      },
      null,
      2
    );
  }
};

export const jobKillTool: Tool = {
  name: "job_kill",
  description: "Terminate a running background shell job and its entire process tree.",
  input_schema: {
    type: "object",
    properties: {
      jobId: {
        type: "string",
        description: "The background job ID to terminate."
      }
    },
    required: ["jobId"]
  },
  isMutating: true,
  metadata: { effect: "external", concurrency: "serial", idempotent: true },
  async run(args: { jobId: string }, context?: ToolExecutionContext): Promise<string> {
    const jobManager = context?.backgroundJobManager || defaultBackgroundJobManager;
    const result = await jobManager.killJob(args.jobId);
    if (!result.ok) {
      return result.message;
    }
    return JSON.stringify(result, null, 2);
  }
};
