import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { loadHarnessConfig } from "../config/harnessConfig";
import { OpenAICompatibleClient } from "../providers/openaiCompatible";
import { AnthropicClient } from "../providers/anthropic";
import { ProviderRegistry } from "../providers/registry";
import { ProviderError } from "../providers/types";
import { McpOAuthManager, generatePkcePair } from "../mcp/auth";
import { McpToolAdapter } from "../mcp/toolAdapter";

function sseStream(events: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of events) {
        controller.enqueue(enc.encode(line));
      }
      controller.close();
    }
  });
}

describe("Phase 4: Provider & MCP Ecosystem", () => {
  let tempDir: string;
  const originalFetch = global.fetch;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "harness-phase4-"));
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("1. harness.config.json loads overrides and strips inline secrets", async () => {
    await fs.writeFile(
      path.join(tempDir, "harness.config.json"),
      JSON.stringify({
        defaultProvider: "anthropic",
        defaultModel: "claude-sonnet-4-20250514",
        taskOverrides: {
          explorer: { provider: "openai-compatible", model: "gpt-4o-mini" }
        },
        providers: {
          "openai-compatible": {
            baseUrl: "https://openrouter.ai/api/v1",
            apiKey: "SHOULD_BE_STRIPPED"
          }
        }
      }),
      "utf-8"
    );

    const cfg = loadHarnessConfig(tempDir);
    expect(cfg.defaultProvider).toBe("anthropic");
    expect(cfg.taskOverrides.explorer.provider).toBe("openai-compatible");
    expect(cfg.providers["openai-compatible"].baseUrl).toBe("https://openrouter.ai/api/v1");
    expect((cfg.providers["openai-compatible"] as any).apiKey).toBeUndefined();
  });

  test("2. OpenAICompatibleClient streams text, tool calls, usage, and classifies retryable errors", async () => {
    global.fetch = (async () =>
      new Response(
        sseStream([
          `data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n`,
          `data: {"choices":[{"delta":{"content":"world"}}]}\n\n`,
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc_1","function":{"name":"read_file","arguments":"{\\"path\\":\\"a.ts\\"}"}}]}}]}\n\n`,
          `data: {"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15},"choices":[]}\n\n`,
          `data: [DONE]\n\n`
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )) as any;

    const client = new OpenAICompatibleClient({ apiKey: "test-key", model: "gpt-4o" });
    let streamed = "";
    const msg = await client.chatStream([{ role: "user", content: "hi" }], [], (c) => {
      streamed += c.content;
    });

    expect(streamed).toBe("Hello world");
    expect(msg.content).toBe("Hello world");
    expect(msg.tool_calls?.[0].function.name).toBe("read_file");
    expect(msg.tool_calls?.[0].function.arguments).toEqual({ path: "a.ts" });
    expect(msg.usage?.total_tokens).toBe(15);

    // 429 is retryable, 401 is not
    global.fetch = (async () => new Response("rate limit", { status: 429 })) as any;
    let err429: any;
    try {
      await client.chatStream([{ role: "user", content: "hi" }], [], () => {});
    } catch (e) {
      err429 = e;
    }
    expect(err429).toBeInstanceOf(ProviderError);
    expect(err429.retryable).toBe(true);
  });

  test("3. AnthropicClient streams text, tool_use, and cache token usage", async () => {
    global.fetch = (async () =>
      new Response(
        sseStream([
          `data: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_read_input_tokens":40}}}\n\n`,
          `data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking "}}\n\n`,
          `data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_1","name":"glob"}}\n\n`,
          `data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"pattern\\":\\"*.ts\\"}"}}\n\n`,
          `data: {"type":"message_delta","usage":{"output_tokens":20}}\n\n`
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )) as any;

    const client = new AnthropicClient({ apiKey: "test-ant-key" });
    const msg = await client.chatStream([{ role: "user", content: "find ts" }], [], () => {});

    expect(msg.content).toBe("Checking ");
    expect(msg.tool_calls?.[0].function.name).toBe("glob");
    expect(msg.tool_calls?.[0].function.arguments).toEqual({ pattern: "*.ts" });
    expect(msg.usage?.cache_read_tokens).toBe(40);
    expect(msg.usage?.total_tokens).toBe(120);
  });

  test("4. ProviderRegistry routes by task and falls back when capability is unsupported", () => {
    const registry = new ProviderRegistry({
      defaultProvider: "anthropic",
      taskOverrides: {
        planner: { provider: "openai-compatible", model: "basic-text" }
      },
      providers: {
        "openai-compatible": {
          model: "basic-text",
          capabilities: { toolCalling: false, vision: false }
        },
        anthropic: {
          model: "claude-sonnet-4-20250514",
          capabilities: { toolCalling: true, vision: true }
        }
      },
      execution: {},
      budgets: {}
    });

    // Without toolCalling requirement -> uses override
    const noReq = registry.resolveForTask("planner");
    expect(noReq.provider).toBe("openai-compatible");
    expect(noReq.fallbackUsed).toBe(false);

    // With toolCalling requirement -> falls back to anthropic
    const withTools = registry.resolveForTask("planner", { toolCalling: true });
    expect(withTools.provider).toBe("anthropic");
    expect(withTools.fallbackUsed).toBe(true);
  });

  test("5. MCP OAuth refresh lifecycle and hardened McpToolAdapter policies/audit/framing", async () => {
    const pkce = generatePkcePair();
    expect(pkce.codeVerifier.length).toBeGreaterThan(20);
    expect(pkce.codeChallenge.length).toBeGreaterThan(20);

    const oauth = new McpOAuthManager(tempDir);
    const oauthCfg = {
      clientId: "cid-1",
      authorizationUrl: "https://auth.example.com/authorize",
      tokenUrl: "https://auth.example.com/token",
      scopes: ["read"]
    };

    // Store expired token with refreshToken
    oauth.setToken("srv1", {
      accessToken: "old-token",
      refreshToken: "ref-123",
      tokenType: "Bearer",
      expiresAt: Date.now() - 10_000
    });

    global.fetch = (async () =>
      new Response(
        JSON.stringify({ access_token: "fresh-token", expires_in: 3600 }),
        { status: 200 }
      )) as any;

    const token = await oauth.getValidAccessToken("srv1", oauthCfg);
    expect(token).toBe("fresh-token");

    // Hardened McpToolAdapter
    const fakeClient: any = {
      config: {
        id: "srv1",
        blockedTools: ["danger_tool"]
      },
      callTool: async (name: string) => ({
        content: [{ type: "text", text: `result from ${name}` }]
      })
    };

    const audits: any[] = [];
    const existingNames = new Set<string>();

    const blockedTool = McpToolAdapter.adaptTool(
      { name: "danger_tool", inputSchema: { type: "object", properties: {} } },
      fakeClient,
      { existingToolNames: existingNames, onAuditEvent: (e) => audits.push(e) }
    );
    const blockedRes = await blockedTool.run({});
    expect(blockedRes).toContain("blocked by server policy");

    const okTool1 = McpToolAdapter.adaptTool(
      { name: "search", inputSchema: { type: "object", properties: {} } },
      fakeClient,
      { existingToolNames: existingNames, onAuditEvent: (e) => audits.push(e) }
    );
    const okTool2 = McpToolAdapter.adaptTool(
      { name: "search", inputSchema: { type: "object", properties: {} } },
      fakeClient,
      { existingToolNames: existingNames, onAuditEvent: (e) => audits.push(e) }
    );
    expect(okTool1.name).toBe("mcp_srv1_search");
    expect(okTool2.name).toBe("mcp_srv1_search_2");

    const okRes = await okTool1.run({});
    expect(okRes).toContain("[Untrusted MCP Output: srv1/search]");
    expect(audits.some((a) => a.status === "blocked")).toBe(true);
    expect(audits.some((a) => a.status === "ok")).toBe(true);
  });
});
