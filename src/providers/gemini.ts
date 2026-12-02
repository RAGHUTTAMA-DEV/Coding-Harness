import { ChatModelClient, ChatRequestOptions, Message, ToolCall, ToolDefinition } from "./types";
import { createAbortError, createLinkedAbortController, ProviderTimeouts } from "./streamHelpers";

type GeminiPart = {
  text?: string;
  functionCall?: { name: string; args?: any };
  functionResponse?: { name: string; response: any };
  thought_signature?: string;
  thought?: boolean;
};

export class GeminiClient implements ChatModelClient {
  private apiKey: string;
  private model: string;
  private baseUrl: string;
  private timeouts: ProviderTimeouts;

  constructor(
    options: {
      apiKey?: string;
      model?: string;
      baseUrl?: string;
      timeouts?: ProviderTimeouts;
    } = {}
  ) {
    this.apiKey = options.apiKey || process.env.GEMINI_API_KEY || "";
    this.model = options.model || "gemini-3.1-flash-lite";
    this.baseUrl = options.baseUrl || "https://generativelanguage.googleapis.com/v1beta/models";
    this.timeouts = {
      connectTimeoutMs: options.timeouts?.connectTimeoutMs ?? 30_000,
      firstTokenTimeoutMs: options.timeouts?.firstTokenTimeoutMs ?? 60_000,
      requestTimeoutMs: options.timeouts?.requestTimeoutMs ?? 300_000
    };
  }

  getModelName(): string {
    return this.model;
  }

  getContextWindow(): number {
    if (this.model.includes("1.5") || this.model.includes("2.5") || this.model.includes("3.")) {
      return 1_000_000;
    }
    return 128_000;
  }

  private sanitizeSchema(schema: any): any {
    if (!schema || typeof schema !== "object") {
      return { type: "object", properties: {} };
    }

    let raw = { ...schema };

    // Resolve anyOf / oneOf if present (common in JSON schemas for optional/nullable types)
    if (Array.isArray(raw.anyOf) && raw.anyOf.length > 0) {
      const isNullable = raw.anyOf.some((s: any) => s && (s.type === "null" || s.nullable === true));
      const nonNullBranch = raw.anyOf.find((s: any) => s && s.type !== "null") || raw.anyOf[0];
      raw = { ...raw, ...(typeof nonNullBranch === "object" ? nonNullBranch : {}) };
      if (isNullable) {
        raw.nullable = true;
      }
      delete raw.anyOf;
    } else if (Array.isArray(raw.oneOf) && raw.oneOf.length > 0) {
      const isNullable = raw.oneOf.some((s: any) => s && (s.type === "null" || s.nullable === true));
      const nonNullBranch = raw.oneOf.find((s: any) => s && s.type !== "null") || raw.oneOf[0];
      raw = { ...raw, ...(typeof nonNullBranch === "object" ? nonNullBranch : {}) };
      if (isNullable) {
        raw.nullable = true;
      }
      delete raw.oneOf;
    }

    // Handle type array e.g. ["string", "null"]
    let schemaType = raw.type;
    let isNullable = raw.nullable === true;
    if (Array.isArray(schemaType)) {
      if (schemaType.includes("null")) {
        isNullable = true;
      }
      schemaType = schemaType.find((t: any) => t !== "null") || "string";
    }

    if (!schemaType && raw.properties) {
      schemaType = "object";
    }

    const sanitized: any = {};

    if (schemaType) {
      sanitized.type = typeof schemaType === "string" ? schemaType.toLowerCase() : "string";
    } else {
      sanitized.type = "object";
    }

    if (raw.description && typeof raw.description === "string") {
      sanitized.description = raw.description;
    }

    if (raw.format && typeof raw.format === "string") {
      sanitized.format = raw.format;
    }

    if (isNullable) {
      sanitized.nullable = true;
    }

    if (Array.isArray(raw.enum)) {
      sanitized.enum = raw.enum.map((e: any) => String(e));
    }

    if (raw.properties && typeof raw.properties === "object") {
      sanitized.properties = {};
      for (const [key, propVal] of Object.entries(raw.properties)) {
        sanitized.properties[key] = this.sanitizeSchema(propVal);
      }
    }

    if (Array.isArray(raw.required)) {
      sanitized.required = raw.required.filter((r: any) => typeof r === "string");
    }

    if (sanitized.type === "array") {
      if (raw.items && typeof raw.items === "object") {
        sanitized.items = this.sanitizeSchema(raw.items);
      } else {
        sanitized.items = { type: "string" };
      }
    }

    return sanitized;
  }

  private formatTools(tools: ToolDefinition[]) {
    if (tools.length === 0) return undefined;

    return [
      {
        functionDeclarations: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          parameters: this.sanitizeSchema(tool.input_schema)
        }))
      }
    ];
  }

  private formatMessages(messages: Message[]) {
    const systemMessages = messages.filter(message => message.role === "system");
    const nonSystemMessages = messages.filter(message => message.role !== "system");

    const systemInstruction = systemMessages.length > 0
      ? {
          parts: [{ text: systemMessages.map(message => message.content).join("\n\n") }]
        }
      : undefined;

    const contents: Array<{ role: string; parts: GeminiPart[] }> = [];

    for (const message of nonSystemMessages) {
      if (message.role === "tool") {
        const fnPart: GeminiPart = {
          functionResponse: {
            name: message.name || "tool",
            response: { content: message.content }
          }
        };
        const prev = contents[contents.length - 1];
        if (prev && prev.role === "user" && prev.parts.some(p => p.functionResponse)) {
          prev.parts.push(fnPart);
        } else {
          contents.push({
            role: "user",
            parts: [fnPart]
          });
        }
        continue;
      }

      if (message.role === "assistant" && message.raw_parts && message.raw_parts.length > 0) {
        contents.push({
          role: "model",
          parts: message.raw_parts
        });
        continue;
      }

      const parts: GeminiPart[] = [];
      if (message.content) {
        parts.push({ text: message.content });
      }

      if (message.tool_calls) {
        for (const toolCall of message.tool_calls) {
          const part: GeminiPart = {
            functionCall: {
              name: toolCall.function.name,
              args: toolCall.function.arguments
            }
          };

          if (toolCall.thought_signature) {
            part.thought_signature = toolCall.thought_signature;
          } else if (message.thought_signature) {
            part.thought_signature = message.thought_signature;
          }

          parts.push(part);
        }
      }

      if (message.thought_signature && !message.tool_calls) {
        parts.push({ thought_signature: message.thought_signature });
      }

      contents.push({
        role: message.role === "assistant" ? "model" : "user",
        parts
      });
    }

    return { systemInstruction, contents };
  }

  async chatStream(
    messages: Message[],
    tools: ToolDefinition[],
    onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void,
    options?: ChatRequestOptions
  ): Promise<Message> {
    if (!this.apiKey) {
      throw new Error("Gemini API key is missing. Set GEMINI_API_KEY or pass apiKey to GeminiClient.");
    }

    const linked = createLinkedAbortController(options?.signal, this.timeouts);
    if (linked.signal.aborted) {
      linked.cleanup();
      throw linked.signal.reason instanceof Error
        ? linked.signal.reason
        : createAbortError("Gemini request aborted before start.");
    }

    const { systemInstruction, contents } = this.formatMessages(messages);
    const requestBody: any = {
      contents,
      tools: this.formatTools(tools)
    };

    if (systemInstruction) {
      requestBody.systemInstruction = systemInstruction;
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      const response = await fetch(`${this.baseUrl}/${this.model}:streamGenerateContent?alt=sse`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey
        },
        body: JSON.stringify(requestBody),
        signal: linked.signal
      });

      linked.markConnected();

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Gemini request failed (${response.status}): ${errText}`);
      }

      let content = "";
      let thinking = "";
      let thoughtSignature = "";
      const toolCalls: ToolCall[] = [];
      const rawParts: GeminiPart[] = [];
      let usageMetadata: any;

      const processCandidateData = (data: any) => {
        const candidate = data?.candidates?.[0];
        const parts: GeminiPart[] = candidate?.content?.parts || [];
        if (data?.usageMetadata) {
          usageMetadata = data.usageMetadata;
        }

        let chunkText = "";
        let chunkThinking = "";
        const chunkToolCalls: ToolCall[] = [];

        for (const part of parts) {
          rawParts.push({ ...part });

          if (part.thought && part.text) {
            thinking += part.text;
            chunkThinking += part.text;
          } else if (part.text) {
            content += part.text;
            chunkText += part.text;
          }

          if (part.thought_signature) {
            thoughtSignature = part.thought_signature;
          }

          if (part.functionCall) {
            const call = part.functionCall;
            const tc: ToolCall = {
              id: `call_${Math.random().toString(36).substring(2, 10)}`,
              thought_signature: part.thought_signature,
              function: {
                name: call.name,
                arguments: call.args ?? {}
              }
            };
            toolCalls.push(tc);
            chunkToolCalls.push(tc);
          }
        }

        if (chunkText || chunkThinking || chunkToolCalls.length > 0) {
          linked.markTokenReceived();
          onChunk({
            content: chunkText,
            thinking: chunkThinking,
            toolCalls: chunkToolCalls
          });
        }
      };

      const contentType = response.headers.get("content-type") || "";
      if (response.body && contentType.includes("text/event-stream")) {
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          if (linked.signal.aborted) {
            await reader.cancel().catch(() => {});
            throw linked.signal.reason instanceof Error
              ? linked.signal.reason
              : createAbortError("Gemini stream aborted.");
          }

          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:")) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr || jsonStr === "[DONE]") continue;
            try {
              const parsed = JSON.parse(jsonStr);
              processCandidateData(parsed);
            } catch {
              // Ignore malformed SSE JSON chunk and continue stream
            }
          }
        }

        if (buffer.trim().startsWith("data:")) {
          const jsonStr = buffer.trim().slice(5).trim();
          if (jsonStr && jsonStr !== "[DONE]") {
            try {
              processCandidateData(JSON.parse(jsonStr));
            } catch {
              // Ignore trailing partial chunk
            }
          }
        }
      } else {
        // Fallback for non-SSE JSON responses (e.g. mocks or single-shot proxies)
        const data: any = await response.json();
        if (Array.isArray(data)) {
          for (const item of data) processCandidateData(item);
        } else {
          processCandidateData(data);
        }
      }

      const finalMsg: Message = {
        role: "assistant",
        content,
        thinking
      };

      if (rawParts.length > 0) {
        finalMsg.raw_parts = rawParts;
      }

      if (thoughtSignature) {
        finalMsg.thought_signature = thoughtSignature;
      }

      if (toolCalls.length > 0) {
        finalMsg.tool_calls = toolCalls;
      }

      if (usageMetadata) {
        finalMsg.usage = {
          prompt_tokens: usageMetadata.promptTokenCount || 0,
          completion_tokens: usageMetadata.candidatesTokenCount || 0,
          total_tokens:
            usageMetadata.totalTokenCount ||
            ((usageMetadata.promptTokenCount || 0) + (usageMetadata.candidatesTokenCount || 0))
        };
      }

      return finalMsg;
    } catch (err: any) {
      if (reader) {
        await reader.cancel().catch(() => {});
      }
      if (linked.signal.aborted) {
        throw linked.signal.reason instanceof Error
          ? linked.signal.reason
          : createAbortError(err?.message || "Gemini request aborted.");
      }
      throw err;
    } finally {
      linked.cleanup();
    }
  }
}