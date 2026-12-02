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

export interface AnthropicClientOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  contextWindow?: number;
  anthropicVersion?: string;
  capabilities?: Partial<ProviderCapabilities>;
}

export class AnthropicClient implements ChatModelClient {
  private apiKey: string;
  private baseUrl: string;
  private model: string;
  private contextWindow: number;
  private anthropicVersion: string;
  private capabilities: ProviderCapabilities;

  constructor(options: AnthropicClientOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY ?? "";
    this.baseUrl = (options.baseUrl || "https://api.anthropic.com/v1").replace(/\/+$/, "");
    this.model = options.model || "claude-sonnet-4-20250514";
    this.contextWindow = options.contextWindow ?? 200_000;
    this.anthropicVersion = options.anthropicVersion || "2023-06-01";
    this.capabilities = {
      toolCalling: options.capabilities?.toolCalling ?? true,
      streaming: options.capabilities?.streaming ?? true,
      vision: options.capabilities?.vision ?? true,
      structuredOutput: options.capabilities?.structuredOutput ?? false,
      promptCaching: options.capabilities?.promptCaching ?? true,
      contextWindow: options.capabilities?.contextWindow ?? this.contextWindow
    };
  }

  getProviderName(): string {
    return "anthropic";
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

  private formatMessages(messages: Message[]): { system?: string; messages: any[] } {
    const systemParts: string[] = [];
    const formatted: any[] = [];

    for (const msg of messages) {
      if (msg.role === "system") {
        if (msg.content) systemParts.push(msg.content);
        continue;
      }

      if (msg.role === "tool") {
        const block = {
          type: "tool_result",
          tool_use_id: msg.tool_call_id || msg.name || "tool",
          content: msg.content
        };
        const prev = formatted[formatted.length - 1];
        if (
          prev &&
          prev.role === "user" &&
          Array.isArray(prev.content) &&
          prev.content[0]?.type === "tool_result"
        ) {
          prev.content.push(block);
        } else {
          formatted.push({ role: "user", content: [block] });
        }
        continue;
      }

      if (msg.role === "assistant") {
        const blocks: any[] = [];
        if (msg.content) {
          blocks.push({ type: "text", text: msg.content });
        }
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            blocks.push({
              type: "tool_use",
              id: tc.id,
              name: tc.function.name,
              input:
                typeof tc.function.arguments === "string"
                  ? safeParse(tc.function.arguments)
                  : tc.function.arguments ?? {}
            });
          }
        }
        formatted.push({
          role: "assistant",
          content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }]
        });
        continue;
      }

      formatted.push({ role: "user", content: msg.content });
    }

    return {
      system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
      messages: formatted
    };
  }

  private formatTools(tools: ToolDefinition[]): any[] | undefined {
    if (!this.capabilities.toolCalling || tools.length === 0) return undefined;
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema,
      ...(t.cache_control && this.capabilities.promptCaching ? { cache_control: t.cache_control } : {})
    }));
  }

  async chatStream(
    messages: Message[],
    tools: ToolDefinition[],
    onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void,
    options?: ChatRequestOptions
  ): Promise<Message> {
    if (!this.apiKey) {
      throw new ProviderError("Anthropic API key is missing (set ANTHROPIC_API_KEY).", {
        provider: "anthropic",
        retryable: false
      });
    }

    const { system, messages: formattedMessages } = this.formatMessages(messages);
    const body: Record<string, any> = {
      model: this.model,
      max_tokens: options?.maxTokens ?? 4096,
      messages: formattedMessages,
      stream: this.capabilities.streaming
    };
    if (system) body.system = system;
    const formattedTools = this.formatTools(tools);
    if (formattedTools) body.tools = formattedTools;
    if (options?.temperature !== undefined) body.temperature = options.temperature;

    const res = await fetch(`${this.baseUrl}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": this.anthropicVersion
      },
      body: JSON.stringify(body),
      signal: options?.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ProviderError(`Anthropic request failed (${res.status}): ${errText}`, {
        provider: "anthropic",
        statusCode: res.status,
        retryable: isRetryableHttpStatus(res.status)
      });
    }

    if (!this.capabilities.streaming || !res.body) {
      const json: any = await res.json();
      let text = "";
      const toolCalls: ToolCall[] = [];
      for (const block of json.content || []) {
        if (block.type === "text") text += block.text || "";
        if (block.type === "tool_use") {
          toolCalls.push({
            id: block.id,
            function: { name: block.name, arguments: block.input ?? {} }
          });
        }
      }
      if (text || toolCalls.length > 0) {
        onChunk({ content: text, thinking: "", toolCalls });
      }
      const u = json.usage;
      return {
        role: "assistant",
        content: text,
        tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        usage: u
          ? {
              prompt_tokens: u.input_tokens ?? 0,
              completion_tokens: u.output_tokens ?? 0,
              total_tokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
              cache_read_tokens: u.cache_read_input_tokens,
              cache_write_tokens: u.cache_creation_input_tokens
            }
          : undefined
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullContent = "";
    const toolBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens: number | undefined;
    let cacheWriteTokens: number | undefined;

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
        if (!data) continue;

        let evt: any;
        try {
          evt = JSON.parse(data);
        } catch {
          continue;
        }

        if (evt.type === "message_start" && evt.message?.usage) {
          inputTokens = evt.message.usage.input_tokens ?? 0;
          cacheReadTokens = evt.message.usage.cache_read_input_tokens;
          cacheWriteTokens = evt.message.usage.cache_creation_input_tokens;
        } else if (evt.type === "message_delta" && evt.usage) {
          outputTokens = evt.usage.output_tokens ?? outputTokens;
        } else if (evt.type === "content_block_start" && evt.content_block?.type === "tool_use") {
          toolBuilders.set(evt.index, {
            id: evt.content_block.id,
            name: evt.content_block.name,
            argsRaw: ""
          });
        } else if (evt.type === "content_block_delta") {
          if (evt.delta?.type === "text_delta" && typeof evt.delta.text === "string") {
            fullContent += evt.delta.text;
            onChunk({ content: evt.delta.text, thinking: "", toolCalls: [] });
          } else if (evt.delta?.type === "input_json_delta" && typeof evt.delta.partial_json === "string") {
            const b = toolBuilders.get(evt.index);
            if (b) b.argsRaw += evt.delta.partial_json;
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
          arguments: safeParse(b.argsRaw)
        }
      }));

    if (finalToolCalls.length > 0) {
      onChunk({ content: "", thinking: "", toolCalls: finalToolCalls });
    }

    return {
      role: "assistant",
      content: fullContent,
      tool_calls: finalToolCalls.length > 0 ? finalToolCalls : undefined,
      usage:
        inputTokens > 0 || outputTokens > 0
          ? {
              prompt_tokens: inputTokens,
              completion_tokens: outputTokens,
              total_tokens: inputTokens + outputTokens,
              cache_read_tokens: cacheReadTokens,
              cache_write_tokens: cacheWriteTokens
            }
          : undefined
    };
  }
}

function safeParse(raw: string): any {
  if (!raw || raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
