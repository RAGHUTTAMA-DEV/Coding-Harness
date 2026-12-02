import {
  ChatModelClient,
  ChatRequestOptions,
  Message,
  ProviderCapabilities,
  ProviderError,
  ToolCall,
  ToolDefinition,
  isRetryableHttpStatus
} from "./types";

export interface OpenAICompatibleOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  contextWindow?: number;
  providerName?: string;
  headers?: Record<string, string>;
  capabilities?: Partial<ProviderCapabilities>;
}

export class OpenAICompatibleClient implements ChatModelClient {
  private apiKey: string;
  private baseUrl: string;
  private model: string;
  private contextWindow: number;
  private providerName: string;
  private extraHeaders: Record<string, string>;
  private capabilities: ProviderCapabilities;

  constructor(options: OpenAICompatibleOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.OPENAI_API_KEY ?? "";
    this.baseUrl = (options.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    this.model = options.model || "gpt-4o-mini";
    this.contextWindow = options.contextWindow ?? 128_000;
    this.providerName = options.providerName || "openai-compatible";
    this.extraHeaders = options.headers || {};
    this.capabilities = {
      toolCalling: options.capabilities?.toolCalling ?? true,
      streaming: options.capabilities?.streaming ?? true,
      vision: options.capabilities?.vision ?? false,
      structuredOutput: options.capabilities?.structuredOutput ?? true,
      promptCaching: options.capabilities?.promptCaching ?? false,
      contextWindow: options.capabilities?.contextWindow ?? this.contextWindow
    };
  }

  getProviderName(): string {
    return this.providerName;
  }

  getModelName(): string {
    return this.model;
  }

  getContextWindow(): number {
    return this.capabilities.contextWindow;
  }

  getCapabilities(): ProviderCapabilities {
    return { ...this.capabilities };
  }

  private formatMessages(messages: Message[]): any[] {
    return messages.map((m) => {
      if (m.role === "tool") {
        return {
          role: "tool",
          tool_call_id: m.tool_call_id || m.name || "tool",
          content: m.content
        };
      }
      if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.tool_calls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: {
              name: tc.function.name,
              arguments:
                typeof tc.function.arguments === "string"
                  ? tc.function.arguments
                  : JSON.stringify(tc.function.arguments ?? {})
            }
          }))
        };
      }
      return {
        role: m.role,
        content: m.content
      };
    });
  }

  private formatTools(tools: ToolDefinition[]): any[] | undefined {
    if (!this.capabilities.toolCalling || tools.length === 0) return undefined;
    return tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema
      }
    }));
  }

  async chatStream(
    messages: Message[],
    tools: ToolDefinition[],
    onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void,
    options?: ChatRequestOptions
  ): Promise<Message> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.extraHeaders
    };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    const body: Record<string, any> = {
      model: this.model,
      messages: this.formatMessages(messages),
      stream: this.capabilities.streaming
    };

    const formattedTools = this.formatTools(tools);
    if (formattedTools) {
      body.tools = formattedTools;
    }
    if (this.capabilities.streaming) {
      body.stream_options = { include_usage: true };
    }
    if (options?.temperature !== undefined) body.temperature = options.temperature;
    if (options?.maxTokens !== undefined) body.max_tokens = options.maxTokens;
    if (options?.responseFormat === "json" && this.capabilities.structuredOutput) {
      body.response_format = { type: "json_object" };
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: options?.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ProviderError(
        `${this.providerName} request failed (${res.status}): ${errText}`,
        {
          provider: this.providerName,
          statusCode: res.status,
          retryable: isRetryableHttpStatus(res.status)
        }
      );
    }

    if (!this.capabilities.streaming || !res.body) {
      const json: any = await res.json();
      const choice = json.choices?.[0]?.message || {};
      const content = choice.content || "";
      const toolCalls: ToolCall[] = (choice.tool_calls || []).map((tc: any, idx: number) => ({
        id: tc.id || `call_${idx}`,
        function: {
          name: tc.function?.name || "",
          arguments: safeJsonParse(tc.function?.arguments)
        }
      }));
      if (content || toolCalls.length > 0) {
        onChunk({ content, thinking: "", toolCalls });
      }
      return {
        role: "assistant",
        content,
        tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        usage: json.usage
          ? {
              prompt_tokens: json.usage.prompt_tokens ?? 0,
              completion_tokens: json.usage.completion_tokens ?? 0,
              total_tokens: json.usage.total_tokens ?? 0
            }
          : undefined
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullContent = "";
    const toolBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
    let usage: Message["usage"] | undefined;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;

        let parsed: any;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }

        if (parsed.usage) {
          usage = {
            prompt_tokens: parsed.usage.prompt_tokens ?? 0,
            completion_tokens: parsed.usage.completion_tokens ?? 0,
            total_tokens: parsed.usage.total_tokens ?? 0
          };
        }

        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === "string" && delta.content.length > 0) {
          fullContent += delta.content;
          onChunk({ content: delta.content, thinking: "", toolCalls: [] });
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            let entry = toolBuilders.get(idx);
            if (!entry) {
              entry = {
                id: tc.id || `call_${idx}`,
                name: tc.function?.name || "",
                argsRaw: ""
              };
              toolBuilders.set(idx, entry);
            } else {
              if (tc.id) entry.id = tc.id;
              if (tc.function?.name) entry.name += tc.function.name;
            }
            if (typeof tc.function?.arguments === "string") {
              entry.argsRaw += tc.function.arguments;
            }
          }
        }
      }
    }

    const finalToolCalls: ToolCall[] = Array.from(toolBuilders.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, b]) => ({
        id: b.id,
        function: {
          name: b.name,
          arguments: safeJsonParse(b.argsRaw)
        }
      }));

    if (finalToolCalls.length > 0) {
      onChunk({ content: "", thinking: "", toolCalls: finalToolCalls });
    }

    return {
      role: "assistant",
      content: fullContent,
      tool_calls: finalToolCalls.length > 0 ? finalToolCalls : undefined,
      usage
    };
  }
}

function safeJsonParse(raw: any): any {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string" || raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
