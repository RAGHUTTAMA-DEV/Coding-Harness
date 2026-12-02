import * as readline from "readline";
import * as fs from "fs/promises";
import * as path from "path";
import {
  ApprovalRecord,
  GuardrailContext,
  GuardrailEvaluationResult,
  GuardrailPolicy,
  PermissionProfile,
  PolicyDecision
} from "./types";
import { PathPolicy } from "./pathPolicy";
import { CommandPolicy } from "./commandPolicy";
import { SecretScanner } from "./secretScanner";
import { ResourcePolicy } from "./resourcePolicy";
import { NetworkPolicy } from "./networkPolicy";
import { computeDiff, computeDiffStats, formatDiff } from "../utils/diff";
import { applyEditContent } from "../tools/edit";

export class PolicyEngine {
  public static readonly POLICY_VERSION = "2.0.0";
  private policies: GuardrailPolicy[] = [];
  private approvalHistory: ApprovalRecord[] = [];
  private sessionApprovals: Set<string> = new Set();
  private defaultProfile: PermissionProfile;

  constructor(customPolicies?: GuardrailPolicy[], defaultProfile: PermissionProfile = "workspace-write") {
    this.defaultProfile = defaultProfile;
    if (customPolicies) {
      this.policies = customPolicies;
    } else {
      this.policies = [
        new PathPolicy(),
        new CommandPolicy(),
        new ResourcePolicy(),
        new SecretScanner(),
        new NetworkPolicy()
      ];
    }
  }

  getApprovalHistory(): ApprovalRecord[] {
    return [...this.approvalHistory];
  }

  isSessionApproved(toolName: string): boolean {
    return this.sessionApprovals.has(toolName);
  }

  grantSessionApproval(toolName: string): void {
    this.sessionApprovals.add(toolName);
  }

  clearSessionApprovals(): void {
    this.sessionApprovals.clear();
  }

  private recordApproval(
    toolName: string,
    evaluation: GuardrailEvaluationResult,
    approved: boolean,
    profile: PermissionProfile,
    source: ApprovalRecord["source"],
    reasonOverride?: string
  ): void {
    this.approvalHistory.push({
      timestamp: new Date().toISOString(),
      policyVersion: PolicyEngine.POLICY_VERSION,
      toolName,
      decision: evaluation.decision,
      approved,
      profile,
      risk: evaluation.risk,
      reason: reasonOverride || evaluation.reason,
      source
    });
  }

  /**
   * Registers an additional policy into the engine.
   */
  registerPolicy(policy: GuardrailPolicy): void {
    this.policies.push(policy);
  }

  /**
   * Evaluates a tool call against all configured policies.
   */
  async evaluate(
    toolName: string,
    args: any,
    context: GuardrailContext
  ): Promise<GuardrailEvaluationResult> {
    const profile: PermissionProfile = context.profile || this.defaultProfile;

    // 0. Per-tool allow/block restrictions
    if (context.blockedTools && context.blockedTools.includes(toolName)) {
      return {
        decision: "DENY",
        risk: "HIGH",
        reason: `Tool '${toolName}' is explicitly blocked by policy.`,
        violatingPolicy: "toolRestriction"
      };
    }
    if (context.allowedTools && !context.allowedTools.includes(toolName)) {
      return {
        decision: "DENY",
        risk: "HIGH",
        reason: `Tool '${toolName}' is not in the allowed tools list.`,
        violatingPolicy: "toolRestriction"
      };
    }

    // 0b. Read-only profile strictly blocks mutating tools
    const mutatingTools = new Set([
      "write_file",
      "edit_file",
      "run_command",
      "job_kill",
      "git_rollback",
      "todo_write",
      "rollback_checkpoint"
    ]);
    if (profile === "read-only" && mutatingTools.has(toolName)) {
      return {
        decision: "DENY",
        risk: "HIGH",
        reason: `Profile 'read-only' denies mutating tool '${toolName}'.`,
        violatingPolicy: "permissionProfile"
      };
    }

    let finalDecision: PolicyDecision = "ALLOW";
    let highestRisk: GuardrailEvaluationResult["risk"] = "LOW";
    let finalReason: string | undefined;
    let violatingPolicy: string | undefined;

    const riskSeverity: Record<string, number> = {
      LOW: 1,
      MEDIUM: 2,
      HIGH: 3,
      CRITICAL: 4
    };

    const effectiveContext: GuardrailContext =
      profile === "trusted" ? context : { ...context, autoConfirm: false };

    for (const policy of this.policies) {
      const result = await policy.evaluate(toolName, args, effectiveContext);

      // DENY is terminal and takes absolute precedence
      if (result.decision === "DENY") {
        return {
          decision: "DENY",
          risk: result.risk || "CRITICAL",
          reason: result.reason,
          violatingPolicy: policy.name
        };
      }

      // Elevate to ASK if any policy requests it
      if (result.decision === "ASK") {
        finalDecision = "ASK";
        if (riskSeverity[result.risk] > riskSeverity[highestRisk]) {
          highestRisk = result.risk;
          finalReason = result.reason;
          violatingPolicy = policy.name;
        }
      }
    }

    return {
      decision: finalDecision,
      risk: highestRisk,
      reason: finalReason,
      violatingPolicy
    };
  }

  /**
   * Intercepts tool execution and enforces guardrails.
   * Returns true if execution is permitted, false if blocked.
   */
  async checkPermission(
    toolName: string,
    args: any,
    context: GuardrailContext,
    rl?: readline.Interface
  ): Promise<boolean> {
    const evaluation = await this.evaluate(toolName, args, context);
    const profile: PermissionProfile = context.profile || this.defaultProfile;

    // 1. Strict DENY (terminal: never overridden by autoConfirm or headless)
    if (evaluation.decision === "DENY") {
      console.error(`\n\x1b[1m\x1b[31m✖ Guardrail Blocked (${evaluation.violatingPolicy || "PolicyEngine"}):\x1b[0m`);
      console.error(`\x1b[31m${evaluation.reason || "Action violates security policies."}\x1b[0m\n`);
      this.recordApproval(toolName, evaluation, false, profile, "policy");
      return false;
    }

    // 2. Auto-approved ALLOW
    if (evaluation.decision === "ALLOW") {
      if (toolName === "run_command" && args.command) {
        console.error(`\x1b[90m✔ Guardrail Auto-Approve: ${args.command}\x1b[0m`);
      }
      this.recordApproval(toolName, evaluation, true, profile, "policy");
      return true;
    }

    // 3. ASK decision — governed by PermissionProfile and autoConfirm
    if (profile === "untrusted" && (evaluation.risk === "HIGH" || evaluation.risk === "CRITICAL" || context.headless)) {
      const reason = `Profile 'untrusted' denies ${evaluation.risk}-risk or headless ASK for '${toolName}'.`;
      console.error(`\x1b[31m✖ ${reason}\x1b[0m`);
      this.recordApproval(toolName, evaluation, false, profile, "headless_profile", reason);
      return false;
    }

    const canAutoApproveAsk =
      Boolean(context.autoConfirm) &&
      (profile === "trusted" ||
        (profile === "workspace-write" && (evaluation.risk === "LOW" || evaluation.risk === "MEDIUM")) ||
        (profile === "untrusted" && evaluation.risk === "LOW" && !context.headless));

    if (canAutoApproveAsk) {
      if (toolName === "run_command" && args.command) {
        console.error(`\x1b[33m✔ Guardrail Auto-Confirm (${evaluation.risk} Risk, ${profile}): ${args.command}\x1b[0m`);
      }
      this.recordApproval(toolName, evaluation, true, profile, "auto_confirm");
      return true;
    }

    if (
      this.sessionApprovals.has(toolName) &&
      evaluation.risk !== "CRITICAL" &&
      !(profile === "untrusted" && evaluation.risk === "HIGH")
    ) {
      this.recordApproval(
        toolName,
        evaluation,
        true,
        profile,
        "user_session",
        evaluation.reason || `Approved for session (${toolName})`
      );
      return true;
    }

    if (context.headless) {
      const reason = `Headless profile '${profile}' does not auto-approve ${evaluation.risk}-risk '${toolName}'.`;
      console.error(`\x1b[31m✖ ${reason}\x1b[0m`);
      this.recordApproval(toolName, evaluation, false, profile, "headless_profile", reason);
      return false;
    }

    // Interactive prompt for user confirmation
    let diffPreview = "";
    let diffSummary = "";
    if (toolName === "write_file" && args.path) {
      try {
        const fullPath = path.resolve(context.workspaceDir, args.path);
        let oldContent = "";
        try {
          oldContent = await fs.readFile(fullPath, "utf-8");
        } catch {
          // File does not exist yet
        }
        const hunks = computeDiff(oldContent, args.content || "");
        const stats = computeDiffStats(hunks);
        diffSummary = `${args.path} (+${stats.added} / -${stats.removed})`;
        diffPreview = formatDiff(hunks);
      } catch {
        // Ignore diff error
      }
    } else if (toolName === "edit_file" && args.path) {
      try {
        const fullPath = path.resolve(context.workspaceDir, args.path);
        const oldContent = await fs.readFile(fullPath, "utf-8");
        const editResult = applyEditContent(oldContent, args);
        if (editResult.success) {
          const hunks = computeDiff(oldContent, editResult.newContent);
          const stats = computeDiffStats(hunks);
          diffSummary = `${args.path} (+${stats.added} / -${stats.removed})`;
          diffPreview = formatDiff(hunks);
        } else {
          diffPreview = `\x1b[31mError generating preview: ${editResult.error}\x1b[0m`;
        }
      } catch {
        // Ignore diff error
      }
    }

    console.log(`\n\x1b[1m\x1b[33m⚠️  Guardrail Authorization Request [${evaluation.risk} Risk]\x1b[0m`);
    if (evaluation.reason) {
      console.log(`Policy:    \x1b[33m${evaluation.reason}\x1b[0m`);
    }
    if (args?.reason) {
      console.log(`Change:    \x1b[36m${args.reason}\x1b[0m`);
    }
    console.log(`Tool:      \x1b[1m\x1b[36m${toolName}\x1b[0m`);
    if (diffSummary) {
      console.log(`File:      \x1b[1m${diffSummary}\x1b[0m`);
    }
    console.log(`Arguments: \x1b[90m${JSON.stringify(args, null, 2)}\x1b[0m`);

    if (diffPreview) {
      console.log(`\n\x1b[1m\x1b[36m--- Diff Preview ---\x1b[0m\n${diffPreview}\n\x1b[1m\x1b[36m--------------------\x1b[0m\n`);
    }

    const allowSessionOption = evaluation.risk !== "CRITICAL";
    const promptText = allowSessionOption
      ? `\x1b[1mAuthorize this action? [y]es / [n]o / [s]ession: \x1b[0m`
      : `\x1b[1mAuthorize this action? [y/N]: \x1b[0m`;

    const handleAnswer = (answer: string): boolean => {
      const normalized = answer.trim().toLowerCase();
      if (allowSessionOption && (normalized === "s" || normalized === "session" || normalized === "a")) {
        this.sessionApprovals.add(toolName);
        this.recordApproval(toolName, evaluation, true, profile, "user_session");
        return true;
      }
      const ok = normalized === "y" || normalized === "yes";
      this.recordApproval(toolName, evaluation, ok, profile, "user");
      return ok;
    };

    return new Promise((resolve) => {
      if (rl) {
        rl.question(promptText, (answer) => {
          resolve(handleAnswer(answer));
        });
      } else {
        const tempRl = readline.createInterface({
          input: process.stdin,
          output: process.stdout
        });
        tempRl.question(promptText, (answer) => {
          tempRl.close();
          resolve(handleAnswer(answer));
        });
      }
    });
  }
}
