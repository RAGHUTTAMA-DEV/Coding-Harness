import { HarnessEvent, JsonlEventSink } from "./eventBus";

export interface ReplayedToolOutcome {
  tool: string;
  toolCallId?: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  success?: boolean;
  outputSummary?: string;
}

export interface ReplayedRunTimeline {
  runId: string;
  replayMode: "inspection_only";
  totalEvents: number;
  skippedCorruptLines: number;
  task?: string;
  cwd?: string;
  status: "completed" | "failed" | "incomplete";
  modelRequests: Array<{ timestamp: string; model: string; provider?: string; messageCount: number }>;
  toolOutcomes: ReplayedToolOutcome[];
  approvals: Array<{ timestamp: string; tool: string; decision: string; risk: string; reason?: string }>;
  checkpoints: Array<{ timestamp: string; checkpointId: string; reason?: string }>;
  verifications: Array<{ timestamp: string; passed: boolean; cycle?: number }>;
  events: HarnessEvent[];
}

/**
 * Deterministic run history inspector and replayer.
 * Reconstructs run timelines from JSONL event logs without re-executing external side effects.
 */
export class RunReplayer {
  private sink: JsonlEventSink;

  constructor(baseDir: string = process.cwd()) {
    this.sink = new JsonlEventSink(baseDir);
  }

  public listRuns(): string[] {
    return this.sink.listRunIds();
  }

  public replay(runId: string): ReplayedRunTimeline {
    const { events, skippedCorruptLines } = this.sink.readEvents(runId);

    const modelRequests: ReplayedRunTimeline["modelRequests"] = [];
    const toolMap = new Map<string, ReplayedToolOutcome>();
    const toolList: ReplayedToolOutcome[] = [];
    const approvals: ReplayedRunTimeline["approvals"] = [];
    const checkpoints: ReplayedRunTimeline["checkpoints"] = [];
    const verifications: ReplayedRunTimeline["verifications"] = [];

    let task: string | undefined;
    let cwd: string | undefined;
    let status: ReplayedRunTimeline["status"] = "incomplete";

    for (const evt of events) {
      if (evt.type === "run.started") {
        task = evt.task;
        cwd = evt.cwd;
      } else if (evt.type === "model.request") {
        modelRequests.push({
          timestamp: evt.timestamp,
          model: evt.model,
          provider: evt.provider,
          messageCount: evt.messageCount
        });
      } else if (evt.type === "tool.started") {
        const key = evt.toolCallId || `${evt.tool}_${toolList.length}`;
        const entry: ReplayedToolOutcome = {
          tool: evt.tool,
          toolCallId: evt.toolCallId,
          startedAt: evt.timestamp
        };
        toolMap.set(key, entry);
        toolList.push(entry);
      } else if (evt.type === "tool.completed") {
        const key = evt.toolCallId || "";
        const existing = key ? toolMap.get(key) : undefined;
        if (existing) {
          existing.completedAt = evt.timestamp;
          existing.durationMs = evt.durationMs;
          existing.success = evt.success;
          existing.outputSummary = evt.outputSummary;
        } else {
          toolList.push({
            tool: evt.tool,
            toolCallId: evt.toolCallId,
            completedAt: evt.timestamp,
            durationMs: evt.durationMs,
            success: evt.success,
            outputSummary: evt.outputSummary
          });
        }
      } else if (evt.type === "guardrail.checked" || evt.type === "guardrail.blocked") {
        approvals.push({
          timestamp: evt.timestamp,
          tool: evt.tool,
          decision: evt.type === "guardrail.blocked" ? "DENY" : evt.decision,
          risk: evt.risk,
          reason: evt.reason
        });
      } else if (evt.type === "checkpoint.created") {
        checkpoints.push({
          timestamp: evt.timestamp,
          checkpointId: evt.checkpointId,
          reason: evt.reason
        });
      } else if (evt.type === "verification.completed") {
        verifications.push({
          timestamp: evt.timestamp,
          passed: evt.passed,
          cycle: evt.cycle
        });
      } else if (evt.type === "run.completed") {
        status = "completed";
      } else if (evt.type === "run.failed") {
        status = "failed";
      }
    }

    return {
      runId,
      replayMode: "inspection_only",
      totalEvents: events.length,
      skippedCorruptLines,
      task,
      cwd,
      status,
      modelRequests,
      toolOutcomes: toolList,
      approvals,
      checkpoints,
      verifications,
      events
    };
  }
}
