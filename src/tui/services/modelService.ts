import { ModelChoice } from "../../cli/bootstrap";
import { ProviderRegistry } from "../../providers/registry";
import { ProviderCapabilities } from "../../providers/types";

export interface ModelEntry {
  choice: ModelChoice;
  provider: string;
  model: string;
  label: string;
  configured: boolean;
  missingCredentialEnv?: string;
  capabilities: ProviderCapabilities;
}

export type ProviderHealthStatus = "unknown" | "checking" | "online" | "offline" | "needs-auth";

const DEFAULT_API_KEY_ENV: Record<string, string> = {
  gemini: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  "openai-compatible": "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  deepseek: "DEEPSEEK_API_KEY"
};

export class ModelService {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly choices: ModelChoice[]
  ) {}

  public listModels(): ModelEntry[] {
    const config = this.registry.getConfig();
    return this.choices.map((choice) => {
      const providerKey = choice.provider.toLowerCase();
      const endpointCfg = config.providers?.[providerKey];
      const apiKeyEnv = endpointCfg?.apiKeyEnv || DEFAULT_API_KEY_ENV[providerKey];

      let configured = true;
      let missingCredentialEnv: string | undefined;
      if (apiKeyEnv && !process.env[apiKeyEnv]) {
        configured = false;
        missingCredentialEnv = apiKeyEnv;
      }

      let capabilities: ProviderCapabilities = {
        toolCalling: true,
        streaming: true,
        vision: providerKey === "gemini",
        structuredOutput: true,
        promptCaching: providerKey === "anthropic",
        contextWindow: endpointCfg?.contextWindow ?? 32_768
      };

      try {
        const client = choice.buildClient();
        capabilities = this.registry.getClientCapabilities(client, providerKey);
      } catch {
        // If client construction requires credentials, keep safe default capabilities
      }

      return {
        choice,
        provider: providerKey,
        model: choice.model,
        label: choice.label,
        configured,
        missingCredentialEnv,
        capabilities
      };
    });
  }

  public groupByProvider(entries: ModelEntry[]): Array<{ provider: string; models: ModelEntry[] }> {
    const groups = new Map<string, ModelEntry[]>();
    for (const entry of entries) {
      const list = groups.get(entry.provider) || [];
      list.push(entry);
      groups.set(entry.provider, list);
    }
    return Array.from(groups.entries()).map(([provider, models]) => ({ provider, models }));
  }

  public async checkProviderHealth(provider: string): Promise<ProviderHealthStatus> {
    const key = provider.toLowerCase();
    if (key === "ollama") {
      const baseUrl =
        this.registry.getConfig().providers?.ollama?.baseUrl || "http://127.0.0.1:11434/api/chat";
      const tagsUrl = baseUrl.replace(/\/api\/chat\/?$/, "/api/tags");
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const res = await fetch(tagsUrl, { signal: controller.signal });
        clearTimeout(timer);
        return res.ok ? "online" : "offline";
      } catch {
        return "offline";
      }
    }

    const endpointCfg = this.registry.getConfig().providers?.[key];
    const apiKeyEnv = endpointCfg?.apiKeyEnv || DEFAULT_API_KEY_ENV[key];
    if (apiKeyEnv && !process.env[apiKeyEnv]) {
      return "needs-auth";
    }
    return "online";
  }
}
