import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Agent } from "../agent";
import { ChatModelClient } from "../client";
import { loadEntriesFromFile } from "../session/sessionStore";
import { McpServerRegistry } from "../mcp/serverRegistry";
import { McpManager } from "../mcp/manager";
import { PolicyEngine } from "../guardrails/policyEngine";

describe("Production Regression Matrix (Phase 4)", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-reg-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("handles malformed tool-call JSON gracefully and recovers on next turn", async () => {
    let step = 0;
    const mockClient: ChatModelClient = {
      async chatStream(messages) {
        step++;
        if (step === 1) {
          return {
            role: "assistant",
            content: "Calling tool with malformed JSON",
            tool_calls: [
              {
                id: "bad_1",
                function: {
                  name: "read_file",
                  arguments: "{invalid json"
                }
              }
            ]
          };
        }
        const toolErr = messages.find((m) => m.role === "tool" && m.tool_call_id === "bad_1");
        expect(toolErr?.content).toContain("Failed to parse tool arguments");
        return { role: "assistant", content: "Recovered after malformed JSON." };
      }
    };

    const agent = new Agent({
      client: mockClient,
      cwd: tempDir,
      headless: true,
      autoConfirm: true,
      enableVerification: false
    });

    const out = await agent.run("Test malformed args");
    expect(out).toBe("Recovered after malformed JSON.");
    expect(step).toBe(2);
  });

  test("retries transient provider disconnect and aborts immediately on AbortSignal", async () => {
    let attempts = 0;
    const flakyClient: ChatModelClient = {
      async chatStream() {
        attempts++;
        if (attempts === 1) {
          throw new Error("ECONNRESET: socket hang up");
        }
        return { role: "assistant", content: "Succeeded after retry" };
      }
    };

    const agent = new Agent({
      client: flakyClient,
      cwd: tempDir,
      headless: true,
      enableVerification: false
    });

    const out = await agent.run("Retry test");
    expect(out).toBe("Succeeded after retry");
    expect(attempts).toBe(2);

    // Now test AbortSignal does not retry
    let abortAttempts = 0;
    const abortController = new AbortController();
    const abortingClient: ChatModelClient = {
      async chatStream() {
        abortAttempts++;
        abortController.abort();
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
    };

    const abortAgent = new Agent({
      client: abortingClient,
      cwd: tempDir,
      headless: true,
      enableVerification: false
    });

    await expect(
      abortAgent.run("Abort test", {}, { signal: abortController.signal })
    ).rejects.toThrow();
    expect(abortAttempts).toBe(1);
  });

  test("detects external user file modifications made while agent is running", async () => {
    const target = path.join(tempDir, "shared.txt");
    fs.writeFileSync(target, "v1", "utf-8");

    let step = 0;
    const mockClient: ChatModelClient = {
      async chatStream() {
        step++;
        if (step === 1) {
          return {
            role: "assistant",
            content: "Read shared.txt",
            tool_calls: [{ id: "r1", function: { name: "read_file", arguments: { path: "shared.txt" } } }]
          };
        }
        if (step === 2) {
          // Simulate user editing the file externally while agent is running
          fs.writeFileSync(target, "v2_by_user", "utf-8");
          return {
            role: "assistant",
            content: "Run harmless command",
            tool_calls: [
              { id: "c1", function: { name: "run_command", arguments: { command: "echo ok" } } }
            ]
          };
        }
        return { role: "assistant", content: "Finished" };
      }
    };

    const invalidated: string[] = [];
    const agent = new Agent({
      client: mockClient,
      cwd: tempDir,
      headless: true,
      autoConfirm: true,
      enableVerification: false
    });

    await agent.run("Watch external edits", {
      onStaleReadInvalidated: (p) => invalidated.push(path.resolve(p))
    });

    expect(invalidated).toContain(path.resolve(target));
  });

  test("loadEntriesFromFile recovers valid session entries when trailing JSONL line is corrupt", () => {
    const sessionPath = path.join(tempDir, "corrupt_session.jsonl");
    const header = { version: 3, sessionId: "s1", cwd: tempDir, createdAt: new Date().toISOString() };
    const entry1 = {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: "user", content: "Hello" }
    };

    fs.writeFileSync(
      sessionPath,
      [JSON.stringify(header), JSON.stringify(entry1), '{"type":"message","corrupt_tail'].join("\n"),
      "utf-8"
    );

    const loaded = loadEntriesFromFile(sessionPath);
    expect(loaded.header.sessionId).toBe("s1");
    expect(loaded.entries.length).toBe(1);
    expect((loaded.entries[0] as any).message.content).toBe("Hello");
  });

  test("McpManager handles unreachable/disconnected server cleanly without crashing", async () => {
    const registry = new McpServerRegistry([
      {
        id: "broken_server",
        command: "nonexistent_mcp_binary_xyz_123",
        args: []
      }
    ]);
    const manager = new McpManager({
      registry,
      policyEngine: new PolicyEngine(),
      getGuardrailContext: () => ({ workspaceDir: tempDir, autoConfirm: false })
    });

    const res = await manager.connectAll();
    expect(res.connected.length).toBe(0);
    expect(res.failed.length).toBe(1);
    expect(res.failed[0].id).toBe("broken_server");
    await manager.disconnectAll();
  });
});
