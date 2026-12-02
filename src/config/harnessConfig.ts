import * as fs from "fs";
import * as path from "path";
import { ProviderCapabilities } from "../providers/types";
import { PermissionProfile } from "../guardrails/types";

export interface ProviderEndpointConfig {
  baseUrl?: string;
  model?: string;
  apiKeyEnv?: string;
  contextWindow?: number;
  capabilities?: Partial<ProviderCapabilities>;
}

export interface HarnessConfig {
  defaultProvider: string;
  defaultModel?: string;
  taskOverrides: Record<string, { provider?: string; model?: string }>;
  providers: Record<string, ProviderEndpointConfig>;
  execution: {
    permissionProfile?: PermissionProfile;
    toolExecutionMode?: "sequential" | "parallel";
    maxIterations?: number;
  };
  budgets: {
    maxIterations?: number;
    maxToolCalls?: number;
    maxExecutionTimeSeconds?: number;
    maxTokens?: number;
    maxCostUsd?: number;
  };
}

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = {
  defaultProvider: "ollama",
  taskOverrides: {},
  providers: {
    ollama: {
      baseUrl: "http://localhost:11434",
      model: "qwen2.5-coder:7b",
      contextWindow: 32_768
    },
    gemini: {
      model: "gemini-2.5-flash",
      apiKeyEnv: "GEMINI_API_KEY",
      contextWindow: 1_000_000
    },
    "openai-compatible": {
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKeyEnv: "OPENAI_API_KEY",
      contextWindow: 128_000
    },
    anthropic: {
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-4-20250514",
      apiKeyEnv: "ANTHROPIC_API_KEY",
      contextWindow: 200_000
    }
  },
  execution: {
    permissionProfile: "workspace-write",
    toolExecutionMode: "parallel"
  },
  budgets: {}
};

const FORBIDDEN_SECRET_KEYS = new Set(["apiKey", "api_key", "secret", "token", "password"]);

function stripInlineSecrets(obj: any): any {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(stripInlineSecrets);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_SECRET_KEYS.has(k)) {
      continue;
    }
    out[k] = stripInlineSecrets(v);
  }
  return out;
}

export function loadHarnessConfig(workspaceDir: string = process.cwd()): HarnessConfig {
  const configPath = path.join(path.resolve(workspaceDir), "harness.config.json");
  if (!fs.existsSync(configPath)) {
    return structuredClone(DEFAULT_HARNESS_CONFIG);
  }

  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    const clean = stripInlineSecrets(raw);

    const mergedProviders: Record<string, ProviderEndpointConfig> = {
      ...DEFAULT_HARNESS_CONFIG.providers
    };
    if (clean.providers && typeof clean.providers === "object") {
      for (const [name, cfg] of Object.entries(clean.providers)) {
        mergedProviders[name] = {
          ...(mergedProviders[name] || {}),
          ...(cfg as ProviderEndpointConfig)
        };
      }
    }

    return {
      defaultProvider:
        typeof clean.defaultProvider === "string"
          ? clean.defaultProvider
          : DEFAULT_HARNESS_CONFIG.defaultProvider,
      defaultModel: typeof clean.defaultModel === "string" ? clean.defaultModel : undefined,
      taskOverrides:
        clean.taskOverrides && typeof clean.taskOverrides === "object"
          ? clean.taskOverrides
          : {},
      providers: mergedProviders,
      execution: {
        ...DEFAULT_HARNESS_CONFIG.execution,
        ...(clean.execution || {})
      },
      budgets: {
        ...DEFAULT_HARNESS_CONFIG.budgets,
        ...(clean.budgets || {})
      }
    };
  } catch {
    return structuredClone(DEFAULT_HARNESS_CONFIG);
  }
}
