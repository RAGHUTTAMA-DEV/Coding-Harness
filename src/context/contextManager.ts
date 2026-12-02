import * as path from "path";
import { ChatModelClient, Message } from "../client";
import { microcompact, summarizeHistory } from "./compaction";

export interface ContextManagerOptions {
  client: ChatModelClient;
  systemPrompt: string;
  projectMemory?: string | null;
  tokenThreshold?: number;
  safetyMargin?: number;
}

export interface CompactionRecord {
  timestamp: string;
  reason: "threshold_exceeded" | "microcompact_only";
  tokensBefore: number;
  tokensAfter: number;
  messagesBefore: number;
  messagesAfter: number;
}

export class ContextManager {
  private messages: Message[] = [];
  private systemPrompt: string;
  private projectMemory: string | null = null;
  private explicitTokenThreshold?: number;
  private safetyMargin: number;
  private client: ChatModelClient;
  private totalTokens: number = 0;
  private hasFreshProviderUsage: boolean = false;
  private compactionHistory: CompactionRecord[] = [];

  constructor(options: ContextManagerOptions) {
    this.client = options.client;
    this.systemPrompt = options.systemPrompt;
    this.projectMemory = options.projectMemory || null;
    this.explicitTokenThreshold = options.tokenThreshold;
    this.safetyMargin = options.safetyMargin ?? 0.75;
  }

  /**
   * Replaces the chat client used for summarization/compaction.
   */
  setClient(client: ChatModelClient) {
    this.client = client;
  }

  setSystemPrompt(prompt: string) {
    this.systemPrompt = prompt;
  }

  setProjectMemory(memory: string | null) {
    this.projectMemory = memory;
  }

  /**
   * Adds a user or assistant/tool message to the history.
   */
  addMessage(msg: Message) {
    this.messages.push(msg);
    this.hasFreshProviderUsage = false;
  }

  /**
   * Returns the dynamic conversation messages list.
   */
  getHistory(): Message[] {
    return this.messages;
  }

  /**
   * Sets history messages directly (useful for testing/compaction).
   */
  setHistory(msgs: Message[]) {
    this.messages = msgs;
  }

  /**
   * Clears the dynamic message history.
   */
  clearHistory() {
    this.messages = [];
    this.totalTokens = 0;
    this.hasFreshProviderUsage = false;
  }

  /**
   * Resolves the full payload to send to the Ollama API,
   * including cached system prompt and project memory elements.
   */
  getPayload(): Message[] {
    const payload: Message[] = [];

    payload.push({
      role: "system",
      content: this.systemPrompt,
      cache_control: { type: "ephemeral" }
    });

    if (this.projectMemory) {
      payload.push({
        role: "system",
        content: `Project Memory (AGENT.md):\n${this.projectMemory}`,
        cache_control: { type: "ephemeral" }
      });
    }

    payload.push(...this.messages);
    return payload;
  }

  /**
   * Scans history and invalidates any read_file results targeting the mutated path.
   * Replaces file contents with a clean tombstone to save space and prevent stale contexts.
   */
  invalidateStaleReads(mutatedPath: string, baseDir: string = process.cwd()): number {
    const resolvedMutation = path.resolve(baseDir, mutatedPath);

    // Build map of tool call IDs to arguments to inspect read paths
    const toolCallInfo = new Map<string, { name: string; args: any }>();
    for (const msg of this.messages) {
      if (msg.role === "assistant" && msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          let parsedArgs = tc.function.arguments;
          if (typeof parsedArgs === "string") {
            try {
              parsedArgs = JSON.parse(parsedArgs);
            } catch {}
          }
          toolCallInfo.set(tc.id, {
            name: tc.function.name,
            args: parsedArgs
          });
        }
      }
    }

    let invalidatedCount = 0;
    for (const msg of this.messages) {
      if (msg.role === "tool" && msg.name === "read_file") {
        const info = toolCallInfo.get(msg.tool_call_id || "");
        if (info && info.args && info.args.path) {
          const resolvedReadPath = path.resolve(baseDir, info.args.path);
          if (resolvedReadPath === resolvedMutation) {
            // Update only if not already tombstoned
            if (!msg.content.startsWith("[File content of")) {
              msg.content = `[File content of ${info.args.path} has been modified by a subsequent edit/write tool call. This read result is now stale and has been invalidated to save context space.]`;
              invalidatedCount++;
            }
          }
        }
      }
    }
    return invalidatedCount;
  }

  /**
   * Tracks total token count from the latest turn.
   */
  updateTokens(assistantMsg: Message) {
    if (assistantMsg.usage) {
      this.totalTokens = assistantMsg.usage.total_tokens;
      this.hasFreshProviderUsage = true;
    }
  }

  /**
   * Estimates payload tokens using a documented ~4 chars/token heuristic.
   */
  estimatePayloadTokens(): number {
    const payload = this.getPayload();
    return Math.ceil(JSON.stringify(payload).length / 4);
  }

  /**
   * Prefers actual provider token usage when fresh; otherwise uses max(lastReported, estimate).
   */
  getEffectiveTokens(): number {
    if (this.hasFreshProviderUsage && this.totalTokens > 0) {
      return this.totalTokens;
    }
    return Math.max(this.totalTokens, this.estimatePayloadTokens());
  }

  getTotalTokens(): number {
    return this.totalTokens;
  }

  getTokenThreshold(): number {
    if (this.explicitTokenThreshold !== undefined) {
      return this.explicitTokenThreshold;
    }
    const modelWindow = this.client.getContextWindow?.();
    if (modelWindow && modelWindow > 0) {
      return Math.floor(modelWindow * this.safetyMargin);
    }
    return 24000;
  }

  getCompactionHistory(): CompactionRecord[] {
    return [...this.compactionHistory];
  }

  /**
   * Triggers microcompaction and evaluates summarization compaction.
   * If effective tokens exceeds threshold, older turns are folded into a system summary.
   * Returns the summary text if summarization occurred, otherwise null.
   */
  async compactIfNeeded(options?: {
    signal?: AbortSignal;
    changedFiles?: string[];
  }): Promise<string | null> {
    const messagesBefore = this.messages.length;
    // 1. Always run microcompaction to clean up duplicate tool executions
    this.messages = microcompact(this.messages);

    const effectiveTokens = this.getEffectiveTokens();
    const threshold = this.getTokenThreshold();

    // 2. If token limit exceeded, trigger summarization compaction
    if (effectiveTokens > threshold && this.messages.length >= 4) {
      const result = await summarizeHistory(this.messages, this.client, options);
      if (result.summary) {
        this.messages = result.messages;

        // Recalculate estimated tokens after compaction
        const tokensAfter = this.estimatePayloadTokens();
        this.totalTokens = tokensAfter;
        this.hasFreshProviderUsage = false;

        this.compactionHistory.push({
          timestamp: new Date().toISOString(),
          reason: "threshold_exceeded",
          tokensBefore: effectiveTokens,
          tokensAfter,
          messagesBefore,
          messagesAfter: this.messages.length
        });

        return result.summary;
      }
    }

    return null;
  }
}
