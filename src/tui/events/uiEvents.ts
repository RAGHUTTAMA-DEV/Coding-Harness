import { ApprovalRequest } from "../../guardrails/types";

export type RuntimeStatus =
  | "Ready"
  | "Thinking"
  | "Running tools"
  | "Waiting for approval"
  | "Interrupted"
  | "Error";

export type ToolExecutionState =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "denied"
  | "cancelled";

export type OverlayKind =
  | "none"
  | "help"
  | "palette"
  | "sessions"
  | "models"
  | "agents"
  | "approval"
  | "confirm"
  | "status"
  | "diff"
  | "mcp"
  | "theme"
  | "debug";

export type RuntimeUiEvent =
  | { type: "run.started"; runId: string; sessionId: string }
  | { type: "assistant.delta"; runId: string; text: string }
  | {
      type: "tool.started";
      runId: string;
      callId: string;
      name: string;
      summary?: string;
      argsSummary?: string;
      filePath?: string;
    }
  | {
      type: "tool.completed";
      runId: string;
      callId: string;
      durationMs?: number;
      preview?: string;
    }
  | {
      type: "tool.failed";
      runId: string;
      callId: string;
      durationMs?: number;
      message: string;
    }
  | {
      type: "tool.denied";
      runId: string;
      callId: string;
      durationMs?: number;
      message: string;
    }
  | { type: "approval.requested"; requestId: string; request: ApprovalRequest }
  | { type: "approval.decided"; requestId: string; approved: boolean }
  | { type: "context.compacted"; summary?: string }
  | { type: "run.interrupted"; runId: string }
  | { type: "run.completed"; runId: string; totalTokens?: number; tokenThreshold?: number }
  | { type: "run.failed"; runId: string; message: string };

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  streaming?: boolean;
}

export interface ToolActivityItem {
  callId: string;
  runId: string;
  name: string;
  summary: string;
  argsSummary?: string;
  state: ToolExecutionState;
  startedAt: number;
  durationMs?: number;
  outputPreview?: string;
  filePath?: string;
  expanded?: boolean;
}

export interface PendingApproval {
  requestId: string;
  request: ApprovalRequest;
  resolve: (approved: boolean) => void;
}

export interface PendingConfirmation {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  resolve: (confirmed: boolean) => void;
}
