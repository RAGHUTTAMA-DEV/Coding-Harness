export interface ToolCall {
  id: string;
  function: {
    name: string;
    arguments: any;
  };
  thought_signature?: string;
}

export interface ProviderCapabilities {
  toolCalling: boolean;
  streaming: boolean;
  vision: boolean;
  structuredOutput: boolean;
  promptCaching: boolean;
  contextWindow: number;
}

export interface Message {
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  thinking?: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  thought_signature?: string;
  raw_parts?: Array<Record<string, any>>;
  cache_control?: { type: "ephemeral" };
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cache_read_tokens?: number;
    cache_write_tokens?: number;
  };
}

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, any>;
    required?: string[];
  };
  cache_control?: { type: "ephemeral" };
}

export interface ChatRequestOptions {
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: "text" | "json";
}

export interface ChatModelClient {
  chatStream(
    messages: Message[],
    tools: ToolDefinition[],
    onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void,
    options?: ChatRequestOptions
  ): Promise<Message>;
  getContextWindow?(): number;
  getModelName?(): string;
  getProviderName?(): string;
  getCapabilities?(): ProviderCapabilities;
}

export class ProviderError extends Error {
  public readonly provider: string;
  public readonly statusCode?: number;
  public readonly retryable: boolean;

  constructor(
    message: string,
    options: { provider: string; statusCode?: number; retryable: boolean }
  ) {
    super(message);
    this.name = "ProviderError";
    this.provider = options.provider;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable;
  }
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || (status >= 500 && status <= 599);
}
