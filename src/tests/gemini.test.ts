import { expect, test, describe, afterEach } from "bun:test";
import { GeminiClient } from "../providers/gemini";
import { Message } from "../providers/types";

describe("GeminiClient thought_signature handling", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test("formats thought_signature in messages", async () => {
    const client = new GeminiClient({ apiKey: "test-api-key" });

    // Mock fetch to return a dummy response
    const mockFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(init?.body as string);
      
      // Verify that the formatted message history contains thought_signature
      const assistantMsg = body.contents.find((c: any) => c.role === "model");
      expect(assistantMsg).toBeDefined();
      const hasSignature = assistantMsg.parts.some((p: any) => p.thought_signature === "test-signature-123");
      expect(hasSignature).toBe(true);

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: "Response text" },
                  { thought_signature: "response-signature-456" }
                ],
                role: "model"
              }
            }
          ]
        }),
        { status: 200 }
      );
    };

    global.fetch = mockFetch as any;

    const messages: Message[] = [
      { role: "user", content: "Hello" },
      {
        role: "assistant",
        content: "Hello",
        tool_calls: [
          {
            id: "call_1",
            function: { name: "glob", arguments: {} }
          }
        ],
        thought_signature: "test-signature-123"
      }
    ];

    const result = await client.chatStream(messages, [], () => {});
    expect(result.content).toBe("Response text");
    expect(result.thought_signature).toBe("response-signature-456");
  });

  test("sanitizes MCP tool schema by stripping x-mcp-header and unsupported properties", async () => {
    const client = new GeminiClient({ apiKey: "test-api-key" });

    let capturedRequestBody: any = null;
    const mockFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      capturedRequestBody = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: "Done" }] },
              role: "model"
            }
          ]
        }),
        { status: 200 }
      );
    };

    global.fetch = mockFetch as any;

    const mcpTool = {
      name: "mcp_github_create_or_update_file",
      description: "Create or update file",
      input_schema: {
        type: "object",
        $schema: "http://json-schema.org/draft-07/schema#",
        additionalProperties: false,
        properties: {
          owner: {
            type: "string",
            description: "Repository owner",
            "x-mcp-header": true
          },
          path: {
            type: ["string", "null"],
            description: "File path"
          }
        },
        required: ["owner"]
      }
    };

    await client.chatStream([{ role: "user", content: "test" }], [mcpTool], () => {});

    expect(capturedRequestBody).toBeDefined();
    const declaration = capturedRequestBody.tools[0].functionDeclarations[0];
    expect(declaration.name).toBe("mcp_github_create_or_update_file");
    expect(declaration.parameters.properties.owner["x-mcp-header"]).toBeUndefined();
    expect(declaration.parameters.$schema).toBeUndefined();
    expect(declaration.parameters.additionalProperties).toBeUndefined();
    expect(declaration.parameters.properties.owner.type).toBe("string");
    expect(declaration.parameters.properties.path.nullable).toBe(true);
  });

  test("streams SSE chunks, sends API key via header, and assembles tool calls", async () => {
    const client = new GeminiClient({ apiKey: "secret-key-123", model: "gemini-2.5-flash" });

    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};

    const encoder = new TextEncoder();
    const sseStream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ thought: true, text: "Thinking..." }] } }]
            })}\n\n`
          )
        );
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ text: "Hello " }] } }]
            })}\n\n`
          )
        );
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      { text: "world" },
                      { functionCall: { name: "read_file", args: { path: "a.ts" } } }
                    ]
                  }
                }
              ],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
            })}\n\n`
          )
        );
        controller.close();
      }
    });

    global.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      return new Response(sseStream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      });
    }) as any;

    const chunks: string[] = [];
    const result = await client.chatStream(
      [{ role: "user", content: "hi" }],
      [],
      (chunk) => {
        if (chunk.content) chunks.push(chunk.content);
      }
    );

    expect(capturedUrl).toContain(":streamGenerateContent?alt=sse");
    expect(capturedUrl).not.toContain("secret-key-123");
    expect(capturedHeaders["x-goog-api-key"]).toBe("secret-key-123");
    expect(chunks).toEqual(["Hello ", "world"]);
    expect(result.content).toBe("Hello world");
    expect(result.thinking).toBe("Thinking...");
    expect(result.tool_calls?.length).toBe(1);
    expect(result.tool_calls?.[0].function.name).toBe("read_file");
    expect(result.usage?.total_tokens).toBe(15);
  });

  test("aborts promptly before response and during SSE streaming", async () => {
    const client = new GeminiClient({ apiKey: "test-key" });

    // 1. Pre-aborted signal
    const preController = new AbortController();
    preController.abort();
    await expect(
      client.chatStream([{ role: "user", content: "hi" }], [], () => {}, {
        signal: preController.signal
      })
    ).rejects.toThrow();

    // 2. Abort mid-stream
    const midController = new AbortController();
    const encoder = new TextEncoder();
    const hangingStream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ text: "First chunk" }] } }]
            })}\n\n`
          )
        );
      }
    });

    global.fetch = (async (_url: any, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => {});
      return new Response(hangingStream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      });
    }) as any;

    await expect(
      client.chatStream(
        [{ role: "user", content: "hi" }],
        [],
        (chunk) => {
          if (chunk.content) {
            midController.abort();
          }
        },
        { signal: midController.signal }
      )
    ).rejects.toThrow();
  });

  test("merges consecutive tool responses into a single user turn for parallel tool calls", async () => {
    const client = new GeminiClient({ apiKey: "test-api-key" });
    let capturedBody: any;

    global.fetch = (async (_url: any, init?: RequestInit) => {
      capturedBody = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "ok" }], role: "model" } }]
        }),
        { status: 200 }
      );
    }) as any;

    const messages: Message[] = [
      { role: "user", content: "Inspect symbols" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "1", function: { name: "symbol_outline", arguments: { path: "src/agent.ts" } } },
          { id: "2", function: { name: "symbol_search", arguments: { query: "Policy" } } }
        ]
      },
      { role: "tool", name: "symbol_outline", tool_call_id: "1", content: "outline-result" },
      { role: "tool", name: "symbol_search", tool_call_id: "2", content: "search-result" }
    ];

    await client.chatStream(messages, [], () => {});

    expect(capturedBody.contents.length).toBe(3);
    expect(capturedBody.contents[2].role).toBe("user");
    expect(capturedBody.contents[2].parts.length).toBe(2);
    expect(capturedBody.contents[2].parts[0].functionResponse.name).toBe("symbol_outline");
    expect(capturedBody.contents[2].parts[1].functionResponse.name).toBe("symbol_search");
  });
});

