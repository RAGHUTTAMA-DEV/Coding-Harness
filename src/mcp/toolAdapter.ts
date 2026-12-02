import { Tool } from "../tools/types";
import { MCPToolDefinition, MCPToolCallResult } from "./types";
import { McpClient } from "./client";
import { PolicyEngine } from "../guardrails/policyEngine";
import { GuardrailContext } from "../guardrails/types";
import { SecretScanner } from "../guardrails/secretScanner";

const MUTATING_PATTERNS = [
  /write/i,
  /edit/i,
  /create/i,
  /update/i,
  /delete/i,
  /remove/i,
  /drop/i,
  /insert/i,
  /execute/i,
  /run/i,
  /exec/i,
  /modify/i,
  /set/i,
  /send/i,
  /post/i,
  /put/i,
  /patch/i
];

export interface McpAuditEvent {
  timestamp: string;
  serverId: string;
  mcpToolName: string;
  adaptedName: string;
  status: "allowed" | "blocked" | "error" | "ok";
  durationMs: number;
  detail?: string;
}

export interface McpAdapterOptions {
  namePrefix?: string;
  existingToolNames?: Set<string>;
  policyEngine?: PolicyEngine;
  getGuardrailContext?: () => GuardrailContext;
  onAuditEvent?: (event: McpAuditEvent) => void;
}

export class McpToolAdapter {
  /**
   * Adapts an MCP tool into a native harness Tool object.
   */
  static adaptTool(
    mcpTool: MCPToolDefinition,
    client: McpClient,
    options: McpAdapterOptions = {}
  ): Tool {
    const serverId = client.config.id;
    const prefix = options.namePrefix ?? `mcp_${serverId}_`;
    let adaptedName = `${prefix}${mcpTool.name}`;
    if (options.existingToolNames) {
      let suffix = 2;
      while (options.existingToolNames.has(adaptedName)) {
        adaptedName = `${prefix}${mcpTool.name}_${suffix++}`;
      }
      options.existingToolNames.add(adaptedName);
    }

    // Determine mutating status
    let isMutating = client.config.isMutatingDefault ?? false;
    if (client.config.isMutatingDefault === undefined) {
      isMutating = MUTATING_PATTERNS.some((pat) => pat.test(mcpTool.name));
    }

    const inputProperties = mcpTool.inputSchema?.properties || {};
    const requiredProps = mcpTool.inputSchema?.required || [];

    const tool: Tool = {
      name: adaptedName,
      description: mcpTool.description
        ? `[MCP:${serverId}] ${mcpTool.description}`
        : `[MCP:${serverId}] Tool '${mcpTool.name}'`,
      input_schema: {
        type: "object",
        properties: inputProperties,
        required: requiredProps
      },
      isMutating,
      run: async (args: any): Promise<string> => {
        const startedAt = Date.now();
        const emitAudit = (status: McpAuditEvent["status"], detail?: string) => {
          options.onAuditEvent?.({
            timestamp: new Date().toISOString(),
            serverId,
            mcpToolName: mcpTool.name,
            adaptedName,
            status,
            durationMs: Date.now() - startedAt,
            detail
          });
        };

        // 0. Per-server / per-tool policy check
        if (client.config.blockedTools?.includes(mcpTool.name)) {
          emitAudit("blocked", "Tool blocked by server policy");
          return `Error: MCP tool '${mcpTool.name}' on server '${serverId}' is blocked by server policy.`;
        }
        if (client.config.allowedTools && !client.config.allowedTools.includes(mcpTool.name)) {
          emitAudit("blocked", "Tool not in server allowedTools list");
          return `Error: MCP tool '${mcpTool.name}' on server '${serverId}' is not in the server's allowedTools list.`;
        }

        // 1. Schema Validation
        const parsedArgs = args && typeof args === "object" ? args : {};
        const validationError = McpToolAdapter.validateSchema(parsedArgs, mcpTool);
        if (validationError) {
          emitAudit("error", validationError);
          return `Error: Invalid arguments for tool '${adaptedName}': ${validationError}`;
        }

        // 2. Guardrail Engine Verification (MCP tools must NOT bypass guardrails)
        if (options.policyEngine && options.getGuardrailContext) {
          const context = options.getGuardrailContext();
          const evaluation = await options.policyEngine.evaluate(adaptedName, parsedArgs, context);

          if (evaluation.decision === "DENY") {
            emitAudit("blocked", evaluation.reason || "PolicyEngine DENY");
            return `Error: Guardrail Blocked (${evaluation.violatingPolicy || "PolicyEngine"}): ${
              evaluation.reason || "Action violates security policies."
            }`;
          }

          const requiresApproval =
            evaluation.decision === "ASK" ||
            client.config.requireApprovalTools?.includes(mcpTool.name);

          if (requiresApproval && !context.autoConfirm) {
            const permitted = await options.policyEngine.checkPermission(
              adaptedName,
              parsedArgs,
              context
            );
            if (!permitted) {
              emitAudit("blocked", "User declined authorization");
              return `Error: Guardrail authorization declined for tool '${adaptedName}'.`;
            }
          }
        }

        // 3. Execution via MCP Client
        try {
          const result: MCPToolCallResult = await client.callTool(mcpTool.name, parsedArgs);
          const formatted = SecretScanner.redact(McpToolAdapter.formatResult(result));
          if (result.isError) {
            emitAudit("error", "MCP tool returned isError=true");
            return formatted;
          }
          emitAudit("ok");
          return `[Untrusted MCP Output: ${serverId}/${mcpTool.name}]\n${formatted}`;
        } catch (err: any) {
          emitAudit("error", err.message);
          return `Error executing MCP tool '${adaptedName}': ${err.message}`;
        }
      }
    };

    return tool;
  }

  /**
   * Validate tool arguments against schema definitions.
   */
  static validateSchema(args: Record<string, any>, mcpTool: MCPToolDefinition): string | null {
    const required = mcpTool.inputSchema?.required || [];
    for (const key of required) {
      if (args[key] === undefined || args[key] === null) {
        return `Missing required parameter '${key}'.`;
      }
    }

    const properties = mcpTool.inputSchema?.properties || {};
    for (const [key, val] of Object.entries(args)) {
      const propDef = properties[key];
      if (propDef && propDef.type) {
        const expectedType = propDef.type;
        const actualType = Array.isArray(val) ? "array" : typeof val;

        if (expectedType === "integer") {
          if (typeof val !== "number" || !Number.isInteger(val)) {
            return `Parameter '${key}' expected integer, received ${actualType}.`;
          }
        } else if (expectedType === "number") {
          if (typeof val !== "number") {
            return `Parameter '${key}' expected number, received ${actualType}.`;
          }
        } else if (expectedType === "array") {
          if (!Array.isArray(val)) {
            return `Parameter '${key}' expected array, received ${actualType}.`;
          }
        } else if (expectedType !== actualType) {
          return `Parameter '${key}' expected ${expectedType}, received ${actualType}.`;
        }
      }
    }

    return null;
  }

  /**
   * Format MCP call result into a text string representation.
   */
  static formatResult(result: MCPToolCallResult): string {
    if (!result || !result.content || result.content.length === 0) {
      return result?.isError ? "Error: MCP tool returned an empty error response." : "(No output from tool)";
    }

    const textParts = result.content.map((item) => {
      if (typeof item === "string") return item;
      if (item.type === "text" && item.text) {
        return item.text;
      }
      if (item.data) {
        return `[Binary Content: ${item.mimeType || "application/octet-stream"}]`;
      }
      return JSON.stringify(item);
    });

    const output = textParts.join("\n").trim();
    if (result.isError) {
      return output.startsWith("Error:") ? output : `Error: ${output}`;
    }
    return output;
  }
}
