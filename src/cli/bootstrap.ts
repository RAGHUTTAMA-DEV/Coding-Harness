import * as fs from "fs";
import * as path from "path";
import { Agent } from "../agent";
import { ChatModelClient } from "../client";
import { PolicyEngine } from "../guardrails/policyEngine";
import { ApprovalRequest } from "../guardrails/types";
import { McpManager } from "../mcp/manager";
import { McpServerRegistry } from "../mcp/serverRegistry";
import { ProviderRegistry } from "../providers/registry";
import { SessionStore } from "../session/sessionStore";

export interface ModelChoice {
  id: string;
  label: string;
  provider: string;
  model: string;
  buildClient: () => ChatModelClient;
}

export interface McpInitSummary {
  connected: string[];
  failed: Array<{ id: string; error: string }>;
  toolCount: number;
}

export interface InteractiveRuntimeContext {
  cwd: string;
  agent: Agent;
  providerRegistry: ProviderRegistry;
  policyEngine: PolicyEngine;
  mcpRegistry: McpServerRegistry;
  mcpManager: McpManager;
  availableModels: ModelChoice[];
  activeModel: ModelChoice;
  sessionId: string;
  mcpSummary: McpInitSummary;
}

export function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const contents = fs.readFileSync(filePath, "utf-8");
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = line
      .slice(separatorIndex + 1)
      .trim()
      .replace(/^['"]|['"]$/g, "");
    if (key && !process.env[key]) {
      process.env[key] = value;
    }
  }
}

export function loadWorkspaceEnv(cwd: string): void {
  loadEnvFile(path.resolve(cwd, "src", ".env"));
  loadEnvFile(path.resolve(cwd, ".env"));
}

export function buildAvailableModels(registry: ProviderRegistry): ModelChoice[] {
  const choices: ModelChoice[] = [
    {
      id: "ollama:qwen3:14b",
      label: "Ollama: qwen3:14b",
      provider: "ollama",
      model: "qwen3:14b",
      buildClient: () => registry.createClient("ollama", { model: "qwen3:14b" })
    },
    {
      id: "ollama:qwen3:8b",
      label: "Ollama: qwen3:8b",
      provider: "ollama",
      model: "qwen3:8b",
      buildClient: () => registry.createClient("ollama", { model: "qwen3:8b" })
    },
    {
      id: "ollama:llama3.1:8b",
      label: "Ollama: llama3.1:8b",
      provider: "ollama",
      model: "llama3.1:8b",
      buildClient: () => registry.createClient("ollama", { model: "llama3.1:8b" })
    },
    {
      id: "gemini:gemini-1.5-flash",
      label: "Gemini: gemini-1.5-flash",
      provider: "gemini",
      model: "gemini-1.5-flash",
      buildClient: () => registry.createClient("gemini", { model: "gemini-1.5-flash" })
    },
    {
      id: "gemini:gemini-2.5-flash",
      label: "Gemini: gemini-2.5-flash",
      provider: "gemini",
      model: "gemini-2.5-flash",
      buildClient: () => registry.createClient("gemini", { model: "gemini-2.5-flash" })
    },
    {
      id: "gemini:gemini-3.1-flash-lite",
      label: "Gemini: gemini-3.1-flash-lite",
      provider: "gemini",
      model: "gemini-3.1-flash-lite",
      buildClient: () => registry.createClient("gemini", { model: "gemini-3.1-flash-lite" })
    }
  ];

  // Include configured provider endpoints from harness.config.json if not already listed
  const config = registry.getConfig();
  if (config.providers) {
    for (const [providerKey, endpointCfg] of Object.entries(config.providers)) {
      if (!endpointCfg?.model) continue;
      const id = `${providerKey}:${endpointCfg.model}`;
      if (!choices.some((c) => c.id === id)) {
        choices.push({
          id,
          label: `${providerKey}: ${endpointCfg.model}`,
          provider: providerKey,
          model: endpointCfg.model,
          buildClient: () => registry.createClient(providerKey, { model: endpointCfg.model })
        });
      }
    }
  }

  return choices;
}

export function resolveInitialModel(cwd: string, choices: ModelChoice[]): ModelChoice {
  try {
    const savedModelPath = path.resolve(cwd, ".sessions", "active_model.txt");
    if (fs.existsSync(savedModelPath)) {
      const savedLabel = fs.readFileSync(savedModelPath, "utf-8").trim();
      const matched = choices.find((m) => m.label === savedLabel || m.id === savedLabel);
      if (matched) {
        return matched;
      }
    }
  } catch {
    // Fallback to default model
  }
  return choices[0];
}

export async function bootstrapInteractiveRuntime(options?: {
  cwd?: string;
  silent?: boolean;
  connectMcp?: boolean;
  onApprovalRequest?: (request: ApprovalRequest) => Promise<boolean>;
}): Promise<InteractiveRuntimeContext> {
  const cwd = path.resolve(options?.cwd || process.cwd());
  const harnessRoot = path.resolve(import.meta.dir, "../..");
  if (fs.existsSync(cwd)) {
    process.chdir(cwd);
  }
  loadWorkspaceEnv(cwd);
  if (harnessRoot !== cwd) {
    loadWorkspaceEnv(harnessRoot);
  }

  const providerRegistry = new ProviderRegistry(cwd);
  const availableModels = buildAvailableModels(providerRegistry);
  const activeModel = resolveInitialModel(cwd, availableModels);
  const activeClient = activeModel.buildClient();

  const cwdMcpPath = path.resolve(cwd, ".mcp.json");
  const rootMcpPath = path.resolve(harnessRoot, ".mcp.json");
  const mcpConfigPath = fs.existsSync(cwdMcpPath) ? cwdMcpPath : rootMcpPath;
  const mcpRegistry = new McpServerRegistry([], mcpConfigPath);
  mcpRegistry.loadFromFile();

  const policyEngine = new PolicyEngine();
  const mcpManager = new McpManager({
    registry: mcpRegistry,
    policyEngine,
    getGuardrailContext: () => ({
      workspaceDir: cwd,
      autoConfirm: false,
      silent: options?.silent ?? false,
      onApprovalRequest: options?.onApprovalRequest
    })
  });

  const mcpSummary: McpInitSummary = {
    connected: [],
    failed: [],
    toolCount: 0
  };

  if (options?.connectMcp !== false) {
    const enabledServers = mcpRegistry.getEnabledServers();
    if (enabledServers.length > 0) {
      try {
        const { connected, failed } = await mcpManager.connectAll();
        mcpSummary.connected = connected;
        mcpSummary.failed = failed;
        if (connected.length > 0) {
          const discovered = await mcpManager.discoverAllTools();
          mcpManager.registerToolsWithHarness();
          mcpSummary.toolCount = discovered.length;
        }
      } catch (err: any) {
        mcpSummary.failed.push({ id: "mcp", error: err?.message || String(err) });
      }
    }
  }

  const agent = new Agent({
    client: activeClient,
    tokenThreshold: 8000,
    cwd,
    policyEngine,
    mcpManager,
    silent: options?.silent ?? false,
    onApprovalRequest: options?.onApprovalRequest
  });

  const sessionId = `session_${Date.now()}`;

  return {
    cwd,
    agent,
    providerRegistry,
    policyEngine,
    mcpRegistry,
    mcpManager,
    availableModels,
    activeModel,
    sessionId,
    mcpSummary
  };
}

export async function saveActiveModelChoice(cwd: string, choice: ModelChoice): Promise<void> {
  const sessionsDir = path.resolve(cwd, ".sessions");
  await fs.promises.mkdir(sessionsDir, { recursive: true });
  await fs.promises.writeFile(path.join(sessionsDir, "active_model.txt"), choice.label, "utf-8");
}

export async function persistSessionMessages(sessionId: string, messages: any[]): Promise<void> {
  await SessionStore.saveSession(sessionId, messages);
}
