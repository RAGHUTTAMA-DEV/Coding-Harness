export type PolicyDecision = "ALLOW" | "ASK" | "DENY";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type PermissionProfile = "read-only" | "workspace-write" | "trusted" | "untrusted";

export interface GuardrailContext {
  workspaceDir: string;
  autoConfirm?: boolean;
  headless?: boolean;
  profile?: PermissionProfile;
  allowedPaths?: string[];
  blockedCommands?: string[];
  allowedTools?: string[];
  blockedTools?: string[];
}

export interface ApprovalRecord {
  timestamp: string;
  policyVersion: string;
  toolName: string;
  decision: PolicyDecision;
  approved: boolean;
  profile: PermissionProfile;
  risk: RiskLevel;
  reason?: string;
  source: "policy" | "auto_confirm" | "user" | "user_session" | "headless_profile";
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
