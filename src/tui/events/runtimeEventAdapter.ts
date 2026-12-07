import { AgentEvents } from "../../agent";
import { ToolCall } from "../../client";
import { SecretScanner } from "../../guardrails/secretScanner";
import { RuntimeUiEvent } from "./uiEvents";

const ANSI_ESCAPE_REGEX =
  // eslint-disable-next-line no-control-regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

export function sanitizeTerminalText(input: string, maxLength: number = 400): string {
  const stripped = input.replace(ANSI_ESCAPE_REGEX, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  const redacted = SecretScanner.redact(stripped);
  const singleLine = redacted.replace(/\r?\n/g, " ").trim();
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  return singleLine.slice(0, maxLength - 3) + "...";
}

export function summarizeToolCall(toolCall: ToolCall): { summary: string; filePath?: string } {
  const name = toolCall.function?.name || "unknown";
  let args: any = toolCall.function?.arguments;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return { summary: sanitizeTerminalText(args, 80) };
    }
  }
  if (!args || typeof args !== "object") {
    return { summary: name };
  }

  const filePath = typeof args.path === "string" ? args.path : undefined;
  if (filePath) {
    return { summary: filePath, filePath };
  }
  if (typeof args.command === "string") {
    return { summary: sanitizeTerminalText(args.command, 80) };
  }
  if (typeof args.pattern === "string") {
    return { summary: `"${sanitizeTerminalText(args.pattern, 60)}"` };
  }
  if (typeof args.query === "string") {
    return { summary: `"${sanitizeTerminalText(args.query, 60)}"` };
  }
  return { summary: sanitizeTerminalText(JSON.stringify(args), 80) };
}

export class RuntimeEventAdapter {
  private activeCalls = new Map<ToolCall, { callId: string; startedAt: number }>();
  private callCounter = 0;

  constructor(private readonly emit: (event: RuntimeUiEvent) => void) {}

  public createAgentEvents(runId: string): AgentEvents {
    return {
      onTextChunk: (text: string) => {
        if (!text) return;
        this.emit({ type: "assistant.delta", runId, text });
      },
      // Deliberately do NOT forward private chain-of-thought (onThinkingChunk) to assistant.delta.
      onToolCall: (toolCall: ToolCall) => {
        const callId = toolCall.id || `call_${runId}_${++this.callCounter}`;
        this.activeCalls.set(toolCall, { callId, startedAt: Date.now() });
        const { summary, filePath } = summarizeToolCall(toolCall);
        const rawArgsStr =
          typeof toolCall.function?.arguments === "string"
            ? toolCall.function.arguments
            : JSON.stringify(toolCall.function?.arguments || {});
        const argsSummary = sanitizeTerminalText(rawArgsStr, 200);
        this.emit({
          type: "tool.started",
          runId,
          callId,
          name: toolCall.function?.name || "unknown",
          summary,
          argsSummary,
          filePath
        });
      },
      onToolResult: (toolCall: ToolCall, result: string) => {
        const tracked = this.activeCalls.get(toolCall);
        const callId = tracked?.callId || toolCall.id || `call_${runId}_${++this.callCounter}`;
        const durationMs = tracked ? Math.max(0, Date.now() - tracked.startedAt) : undefined;
        this.activeCalls.delete(toolCall);

        const preview = sanitizeTerminalText(result || "", 240);
        if (result.startsWith("Error: Permission denied")) {
          this.emit({
            type: "tool.denied",
            runId,
            callId,
            durationMs,
            message: preview
          });
        } else if (result.startsWith("Error:") || result.startsWith("Error executing tool:")) {
          this.emit({
            type: "tool.failed",
            runId,
            callId,
            durationMs,
            message: preview
          });
        } else {
          this.emit({
            type: "tool.completed",
            runId,
            callId,
            durationMs,
            preview
          });
        }
      },
      onCompaction: (summary: string) => {
        this.emit({
          type: "context.compacted",
          summary: sanitizeTerminalText(summary, 200)
        });
      }
    };
  }
}
