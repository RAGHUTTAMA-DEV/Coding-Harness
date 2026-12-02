import { ChatModelClient, ProviderCapabilities } from "./types";
import { OllamaClient } from "./ollama";
import { GeminiClient } from "./gemini";
import { OpenAICompatibleClient } from "./openaiCompatible";
import { AnthropicClient } from "./anthropic";
import { HarnessConfig, ProviderEndpointConfig, loadHarnessConfig } from "../config/harnessConfig";

export type ProviderFactory = (
  endpointCfg: ProviderEndpointConfig,
  overrides?: { model?: string; baseUrl?: string; apiKey?: string; contextWindow?: number }
) => ChatModelClient;

export interface CapabilityRequirements {
  toolCalling?: boolean;
  streaming?: boolean;
  vision?: boolean;
  structuredOutput?: boolean;
  promptCaching?: boolean;
  minContextWindow?: number;
}

export class ProviderRegistry {
  private factories: Map<string, ProviderFactory> = new Map();
  private config: HarnessConfig;

  constructor(workspaceDirOrConfig?: string | HarnessConfig) {
    this.config =
      typeof workspaceDirOrConfig === "string" || workspaceDirOrConfig === undefined
        ? loadHarnessConfig(workspaceDirOrConfig)
        : workspaceDirOrConfig;

    this.registerBuiltins();
  }

  private registerBuiltins(): void {
    this.factories.set("ollama", (cfg, overrides) => {
      return new OllamaClient({
        baseUrl: overrides?.baseUrl || cfg.baseUrl,
        model: overrides?.model || cfg.model,
        contextWindow: overrides?.contextWindow || cfg.contextWindow
      });
    });

    this.factories.set("gemini", (cfg, overrides) => {
      const apiKey =
        overrides?.apiKey ?? (cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : process.env.GEMINI_API_KEY);
      return new GeminiClient({
        apiKey,
        model: overrides?.model || cfg.model
      });
    });

    const openAiFactory: ProviderFactory = (cfg, overrides) => {
      const apiKey =
        overrides?.apiKey ?? (cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : process.env.OPENAI_API_KEY);
      return new OpenAICompatibleClient({
        apiKey,
        baseUrl: overrides?.baseUrl || cfg.baseUrl,
        model: overrides?.model || cfg.model,
        contextWindow: overrides?.contextWindow || cfg.contextWindow,
        capabilities: cfg.capabilities
      });
    };

    for (const alias of ["openai-compatible", "openai", "openrouter", "vllm", "lmstudio", "deepseek"]) {
      this.factories.set(alias, openAiFactory);
    }

    this.factories.set("anthropic", (cfg, overrides) => {
      const apiKey =
        overrides?.apiKey ??
        (cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : process.env.ANTHROPIC_API_KEY);
      return new AnthropicClient({
        apiKey,
        baseUrl: overrides?.baseUrl || cfg.baseUrl,
        model: overrides?.model || cfg.model,
        contextWindow: overrides?.contextWindow || cfg.contextWindow,
        capabilities: cfg.capabilities
      });
    });
  }

  public registerProvider(name: string, factory: ProviderFactory): void {
    this.factories.set(name.toLowerCase(), factory);
  }

  public getConfig(): HarnessConfig {
    return this.config;
  }

  public listProviders(): string[] {
    return Array.from(this.factories.keys());
  }

  public createClient(
    providerName?: string,
    overrides?: { model?: string; baseUrl?: string; apiKey?: string; contextWindow?: number }
  ): ChatModelClient {
    const name = (providerName || this.config.defaultProvider || "ollama").toLowerCase();
    const factory = this.factories.get(name);
    if (!factory) {
      throw new Error(
        `Unknown provider '${name}'. Registered providers: ${this.listProviders().join(", ")}`
      );
    }

    const endpointCfg =
      this.config.providers[name] ||
      this.config.providers["openai-compatible"] ||
      {};

    const mergedOverrides = {
      ...overrides,
      model:
        overrides?.model ||
        (!providerName && this.config.defaultModel ? this.config.defaultModel : undefined)
    };

    return factory(endpointCfg, mergedOverrides);
  }

  public getClientCapabilities(client: ChatModelClient, providerName?: string): ProviderCapabilities {
    if (client.getCapabilities) {
      return client.getCapabilities();
    }
    const name = (providerName || client.getProviderName?.() || "").toLowerCase();
    const endpointCaps = this.config.providers[name]?.capabilities;
    const contextWindow =
      client.getContextWindow?.() ??
      this.config.providers[name]?.contextWindow ??
      32_768;

    return {
      toolCalling: endpointCaps?.toolCalling ?? true,
      streaming: endpointCaps?.streaming ?? true,
      vision: endpointCaps?.vision ?? name === "gemini",
      structuredOutput: endpointCaps?.structuredOutput ?? true,
      promptCaching: endpointCaps?.promptCaching ?? name === "anthropic",
      contextWindow
    };
  }

  /**
   * Capability-aware routing: resolves the configured provider/model for a task or role,
   * verifying it satisfies all required capabilities (falling back to defaultProvider if not).
   */
  public resolveForTask(
    taskOrRole: string,
    requirements?: CapabilityRequirements
  ): { provider: string; client: ChatModelClient; capabilities: ProviderCapabilities; fallbackUsed: boolean } {
    const override = this.config.taskOverrides[taskOrRole];
    const primaryProvider = (override?.provider || this.config.defaultProvider || "ollama").toLowerCase();
    const primaryClient = this.createClient(primaryProvider, { model: override?.model });
    const primaryCaps = this.getClientCapabilities(primaryClient, primaryProvider);

    if (!requirements || this.satisfiesRequirements(primaryCaps, requirements)) {
      return {
        provider: primaryProvider,
        client: primaryClient,
        capabilities: primaryCaps,
        fallbackUsed: false
      };
    }

    // Attempt fallback to defaultProvider if override didn't satisfy requirements
    const defaultProvider = (this.config.defaultProvider || "ollama").toLowerCase();
    if (defaultProvider !== primaryProvider) {
      const fallbackClient = this.createClient(defaultProvider);
      const fallbackCaps = this.getClientCapabilities(fallbackClient, defaultProvider);
      if (this.satisfiesRequirements(fallbackCaps, requirements)) {
        return {
          provider: defaultProvider,
          client: fallbackClient,
          capabilities: fallbackCaps,
          fallbackUsed: true
        };
      }
    }

    throw new Error(
      `Provider '${primaryProvider}' does not satisfy capability requirements: ${JSON.stringify(requirements)}`
    );
  }

  private satisfiesRequirements(
    caps: ProviderCapabilities,
    req: CapabilityRequirements
  ): boolean {
    if (req.toolCalling && !caps.toolCalling) return false;
    if (req.streaming && !caps.streaming) return false;
    if (req.vision && !caps.vision) return false;
    if (req.structuredOutput && !caps.structuredOutput) return false;
    if (req.promptCaching && !caps.promptCaching) return false;
    if (req.minContextWindow && caps.contextWindow < req.minContextWindow) return false;
    return true;
  }
}
