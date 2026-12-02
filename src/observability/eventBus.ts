import * as fs from "fs";
import * as path from "path";
import { SecretScanner } from "../guardrails/secretScanner";

export interface BaseHarnessEvent {
  timestamp: string;
  runId: string;
  agentId?: string;
  parentAgentId?: string;
  taskId?: string;
  status?: "started" | "ok" | "error" | "blocked" | "paused" | "resumed" | "cancelled";
  durationMs?: number;
}

export type HarnessEvent =
  | (BaseHarnessEvent & { type: "run.started"; task?: string; cwd?: string })
  | (BaseHarnessEvent & { type: "model.request"; model: string; provider?: string; messageCount: number })
  | (BaseHarnessEvent & {
      type: "model.response";
      model: string;
      provider?: string;
      firstTokenMs?: number;
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
      toolCallCount: number;
    })
  | (BaseHarnessEvent & { type: "tool.started"; tool: string; toolCallId?: string; argsSummary?: string })
  | (BaseHarnessEvent & { type: "tool.completed"; tool: string; toolCallId?: string; success: boolean; outputSummary?: string })
  | (BaseHarnessEvent & { type: "guardrail.checked"; tool: string; decision: string; risk: string; reason?: string })
  | (BaseHarnessEvent & { type: "guardrail.blocked"; tool: string; reason: string; risk: string })
  | (BaseHarnessEvent & { type: "checkpoint.created"; checkpointId: string; reason?: string })
  | (BaseHarnessEvent & { type: "verification.completed"; passed: boolean; cycle?: number })
  | (BaseHarnessEvent & { type: "context.compacted"; reason?: string; tokensBefore?: number; tokensAfter?: number })
  | (BaseHarnessEvent & { type: "run.completed"; filesChanged?: number; totalTokens?: number; estimatedCostUsd?: number })
  | (BaseHarnessEvent & { type: "run.failed"; error: string });

export type HarnessEventInput =
  HarnessEvent extends infer E
    ? E extends BaseHarnessEvent
      ? Omit<E, "timestamp"> & { timestamp?: string }
      : never
    : never;

export type EventSubscriber = (event: HarnessEvent) => void;

export class JsonlEventSink {
  private eventsDir: string;

  constructor(baseDir: string = process.cwd()) {
    this.eventsDir = path.resolve(baseDir, ".harness", "events");
  }

  public getEventsDir(): string {
    return this.eventsDir;
  }

  public getEventFilePath(runId: string): string {
    const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.eventsDir, `${safeId}.jsonl`);
  }

  public listRunIds(): string[] {
    if (!fs.existsSync(this.eventsDir)) return [];
    return fs
      .readdirSync(this.eventsDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.replace(/\.jsonl$/, ""));
  }

  public append(event: HarnessEvent): void {
    fs.mkdirSync(this.eventsDir, { recursive: true });
    const filePath = this.getEventFilePath(event.runId);
    const rawLine = JSON.stringify(event);
    const redactedLine = SecretScanner.redact(rawLine);
    fs.appendFileSync(filePath, redactedLine + "\n", "utf-8");
  }

  public readEvents(runId: string): { events: HarnessEvent[]; skippedCorruptLines: number } {
    const filePath = this.getEventFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return { events: [], skippedCorruptLines: 0 };
    }

    const content = fs.readFileSync(filePath, "utf-8");
    const lines = content.split(/\r?\n/);
    const events: HarnessEvent[] = [];
    let skippedCorruptLines = 0;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as HarnessEvent;
        if (parsed && parsed.type && parsed.runId) {
          events.push(parsed);
        } else {
          skippedCorruptLines++;
        }
      } catch {
        skippedCorruptLines++;
      }
    }

    return { events, skippedCorruptLines };
  }
}

export class EventBus {
  private subscribers: Set<EventSubscriber> = new Set();
  private sink?: JsonlEventSink;
  private history: HarnessEvent[] = [];

  constructor(options?: { sink?: JsonlEventSink }) {
    this.sink = options?.sink;
  }

  public subscribe(listener: EventSubscriber): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  public emit(eventInput: HarnessEventInput): HarnessEvent {
    const event: HarnessEvent = {
      ...eventInput,
      timestamp: eventInput.timestamp || new Date().toISOString()
    } as HarnessEvent;

    this.history.push(event);
    this.sink?.append(event);

    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // Never break execution on subscriber error
      }
    }

    return event;
  }

  public getHistory(): HarnessEvent[] {
    return [...this.history];
  }
}
