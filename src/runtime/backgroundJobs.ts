import { ExecutionBackend } from "../sandbox/executionBackend";

export type BackgroundJobState =
  | "running"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled";

export interface BackgroundJobStatus {
  jobId: string;
  runId: string;
  cwd: string;
  command: string;
  pid?: number;
  state: BackgroundJobState;
  exitCode: number | null;
  startedAt: number;
  finishedAt?: number;
  durationMs: number;
  stdoutLength: number;
  stderrLength: number;
}

interface InternalJobRecord {
  jobId: string;
  runId: string;
  cwd: string;
  command: string;
  pid?: number;
  state: BackgroundJobState;
  exitCode: number | null;
  startedAt: number;
  finishedAt?: number;
  stdoutBuffer: string;
  stderrBuffer: string;
  combinedBuffer: string;
  killRequested: boolean;
  backend: ExecutionBackend;
  completion: Promise<void>;
}

const MAX_STREAM_CHARS = 200_000;

function appendBounded(current: string, chunk: string): string {
  const next = current + chunk;
  if (next.length <= MAX_STREAM_CHARS) {
    return next;
  }
  return next.slice(next.length - MAX_STREAM_CHARS);
}

export class BackgroundJobManager {
  private jobs: Map<string, InternalJobRecord> = new Map();

  async startJob(params: {
    runId: string;
    cwd: string;
    command: string;
    backend: ExecutionBackend;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<BackgroundJobStatus> {
    const record: InternalJobRecord = {
      jobId: "",
      runId: params.runId,
      cwd: params.cwd,
      command: params.command,
      state: "running",
      exitCode: null,
      startedAt: Date.now(),
      stdoutBuffer: "",
      stderrBuffer: "",
      combinedBuffer: "",
      killRequested: false,
      backend: params.backend,
      completion: Promise.resolve()
    };

    const job = await params.backend.start({
      command: params.command,
      cwd: params.cwd,
      timeoutMs: params.timeoutMs ?? 0, // 0 = no timeout unless explicitly specified
      maxOutputChars: MAX_STREAM_CHARS,
      signal: params.signal,
      onStdout: (chunk) => {
        record.stdoutBuffer = appendBounded(record.stdoutBuffer, chunk);
        record.combinedBuffer = appendBounded(record.combinedBuffer, chunk);
      },
      onStderr: (chunk) => {
        record.stderrBuffer = appendBounded(record.stderrBuffer, chunk);
        record.combinedBuffer = appendBounded(record.combinedBuffer, chunk);
      }
    });

    record.jobId = job.jobId;
    record.pid = job.pid;

    record.completion = job.completion.then((result) => {
      record.finishedAt = Date.now();
      record.exitCode = result.exitCode;
      if (record.killRequested || result.aborted) {
        record.state = "cancelled";
      } else if (result.timedOut) {
        record.state = "timed_out";
      } else if (result.exitCode === 0) {
        record.state = "completed";
      } else {
        record.state = "failed";
      }
    });

    this.jobs.set(record.jobId, record);
    return this.toStatus(record);
  }

  getStatus(jobId: string): BackgroundJobStatus | undefined {
    const record = this.jobs.get(jobId);
    return record ? this.toStatus(record) : undefined;
  }

  listJobs(runId?: string): BackgroundJobStatus[] {
    const list: BackgroundJobStatus[] = [];
    for (const record of this.jobs.values()) {
      if (!runId || record.runId === runId) {
        list.push(this.toStatus(record));
      }
    }
    return list;
  }

  getOutput(
    jobId: string,
    options?: { stream?: "combined" | "stdout" | "stderr"; offset?: number; limit?: number }
  ):
    | {
        found: true;
        status: BackgroundJobStatus;
        text: string;
        offset: number;
        nextOffset: number;
        totalLength: number;
        hasMore: boolean;
      }
    | { found: false } {
    const record = this.jobs.get(jobId);
    if (!record) {
      return { found: false };
    }

    const stream = options?.stream ?? "combined";
    const full =
      stream === "stdout"
        ? record.stdoutBuffer
        : stream === "stderr"
        ? record.stderrBuffer
        : record.combinedBuffer;

    const totalLength = full.length;
    const offset = Math.max(0, Math.min(options?.offset ?? 0, totalLength));
    const limit = Math.max(1, Math.min(options?.limit ?? 8000, 32000));
    const slice = full.slice(offset, offset + limit);
    const nextOffset = offset + slice.length;

    return {
      found: true,
      status: this.toStatus(record),
      text: slice,
      offset,
      nextOffset,
      totalLength,
      hasMore: nextOffset < totalLength
    };
  }

  async killJob(jobId: string): Promise<{ ok: boolean; status?: BackgroundJobStatus; message: string }> {
    const record = this.jobs.get(jobId);
    if (!record) {
      return { ok: false, message: `Error: Background job '${jobId}' not found.` };
    }
    if (record.state !== "running") {
      return {
        ok: true,
        status: this.toStatus(record),
        message: `Job '${jobId}' is already in terminal state '${record.state}'.`
      };
    }

    record.killRequested = true;
    await record.backend.terminate(jobId);
    await record.completion;
    return {
      ok: true,
      status: this.toStatus(record),
      message: `Success: Terminated background job '${jobId}' (state: ${record.state}).`
    };
  }

  async killJobsForRun(runId: string): Promise<void> {
    const running = Array.from(this.jobs.values()).filter(
      (j) => j.runId === runId && j.state === "running"
    );
    await Promise.all(running.map((j) => this.killJob(j.jobId)));
  }

  private toStatus(record: InternalJobRecord): BackgroundJobStatus {
    const end = record.finishedAt ?? Date.now();
    return {
      jobId: record.jobId,
      runId: record.runId,
      cwd: record.cwd,
      command: record.command,
      pid: record.pid,
      state: record.state,
      exitCode: record.exitCode,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      durationMs: Math.max(0, end - record.startedAt),
      stdoutLength: record.stdoutBuffer.length,
      stderrLength: record.stderrBuffer.length
    };
  }
}

export const defaultBackgroundJobManager = new BackgroundJobManager();
