export type PolicyDecision = "ALLOW" | "ASK" | "DENY";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface ApprovalRequest {
  toolName: string;
  args: any;
  risk: RiskLevel;
  reason?: string;
  violatingPolicy?: string;
  workspaceDir: string;
  diffPreview?: string;
}

export interface GuardrailContext {
  workspaceDir: string;
  autoConfirm?: boolean;
  allowedPaths?: string[];
  blockedCommands?: string[];
  silent?: boolean;
  onApprovalRequest?: (request: ApprovalRequest) => Promise<boolean>;
}

export interface GuardrailEvaluationResult {
  decision: PolicyDecision;
  risk: RiskLevel;
  reason?: string;
  violatingPolicy?: string;
  sanitizedArgs?: Record<string, any>;
}

export interface GuardrailPolicy {
  name: string;
  description: string;
  evaluate(toolName: string, args: any, context: GuardrailContext): Promise<GuardrailEvaluationResult>;
}
