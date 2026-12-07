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

  test("groups consecutive tool responses into one user turn and converts orphaned tool messages", async () => {
    const client = new GeminiClient({ apiKey: "test-api-key" });
    let capturedRequestBody: any = null;
    global.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      capturedRequestBody = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "OK" }], role: "model" } }]
        }),
        { status: 200 }
      );
    }) as any;

    const messages: Message[] = [
      // Orphaned tool result without preceding functionCall
      { role: "tool", name: "run_command", tool_call_id: "orphan", content: "old output" },
      { role: "user", content: "Check files" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "c1", function: { name: "read_file", arguments: { path: "a.ts" } } },
          { id: "c2", function: { name: "read_file", arguments: { path: "b.ts" } } }
        ]
      },
      { role: "tool", name: "read_file", tool_call_id: "c1", content: "a" },
      { role: "tool", name: "read_file", tool_call_id: "c2", content: "b" }
    ];

    await client.chatStream(messages, [], () => {});
    const contents = capturedRequestBody.contents;
    // Orphaned tool result becomes plain text, not functionResponse
    expect(contents[0].parts[0].functionResponse).toBeUndefined();
    expect(contents[0].parts[0].text).toContain("old output");
    // Parallel tool responses are grouped into a single user turn
    expect(contents[3].role).toBe("user");
    expect(contents[3].parts.length).toBe(2);
    expect(contents[3].parts[0].functionResponse.name).toBe("read_file");
    expect(contents[3].parts[1].functionResponse.name).toBe("read_file");
  });
});

