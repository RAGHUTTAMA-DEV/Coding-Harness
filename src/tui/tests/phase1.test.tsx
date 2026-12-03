import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Agent } from "../../agent";
import { ChatModelClient, Message, ToolCall, ToolDefinition } from "../../client";
import { PolicyEngine } from "../../guardrails/policyEngine";
import { McpManager } from "../../mcp/manager";
import { McpServerRegistry } from "../../mcp/serverRegistry";
import { ProviderRegistry } from "../../providers/registry";
import { App } from "../app/App";
import { TerminalLifecycle } from "../app/lifecycle";
import { RuntimeEventAdapter, sanitizeTerminalText } from "../events/runtimeEventAdapter";
import { RuntimeUiEvent } from "../events/uiEvents";
import { ApplicationController } from "../services/applicationController";
import { createAppStore } from "../state/appStore";

class FakeChatClient implements ChatModelClient {
  constructor(private readonly responseText: string) {}

  async chatStream(
    _messages: Message[],
    _tools: ToolDefinition[],
    onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void
  ): Promise<Message> {
    onChunk({ content: "", thinking: "secret chain of thought", toolCalls: [] });
    onChunk({ content: this.responseText, thinking: "", toolCalls: [] });
    return {
      role: "assistant",
      content: this.responseText,
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    };
  }

  getContextWindow(): number {
    return 8000;
  }
}

describe("Phase 1 — Runtime Adapter, State, Lifecycle, and TUI Shell", () => {
  test("RuntimeEventAdapter maps text/tool events and never leaks thinking chunks", () => {
    const emitted: RuntimeUiEvent[] = [];
    const adapter = new RuntimeEventAdapter((e) => emitted.push(e));
    const events = adapter.createAgentEvents("run_1");

    events.onThinkingChunk?.("internal reasoning should never appear");
    events.onTextChunk?.("Visible reply");

    const toolCall: ToolCall = {
      id: "tc_1",
      function: { name: "read_file", arguments: JSON.stringify({ path: "src/agent.ts" }) }
    };
    events.onToolCall?.(toolCall);
    events.onToolResult?.(toolCall, "line 1\n\x1b[31mred\x1b[0m\nsk-ant-api03-12345678901234567890");

    const deniedCall: ToolCall = {
      id: "tc_2",
      function: { name: "run_command", arguments: JSON.stringify({ command: "rm -rf /" }) }
    };
    events.onToolCall?.(deniedCall);
    events.onToolResult?.(deniedCall, "Error: Permission denied by user for executing 'run_command'.");

    expect(emitted.some((e) => e.type === "assistant.delta" && e.text.includes("internal reasoning"))).toBe(false);
    expect(emitted.find((e) => e.type === "assistant.delta")).toEqual({
      type: "assistant.delta",
      runId: "run_1",
      text: "Visible reply"
    });

    const completed = emitted.find((e) => e.type === "tool.completed");
    expect(completed?.type).toBe("tool.completed");
    if (completed?.type === "tool.completed") {
      expect(completed.callId).toBe("tc_1");
      expect(completed.preview).not.toContain("\x1b[31m");
      expect(completed.preview).not.toContain("sk-ant-api03-12345678901234567890");
    }

    const denied = emitted.find((e) => e.type === "tool.denied");
    expect(denied?.type).toBe("tool.denied");
  });

  test("sanitizeTerminalText strips ANSI codes and redacts secrets", () => {
    const raw = "\x1b[32mOK\x1b[0m token=ghp_1234567890abcdefghijklmnopqrstuvwxyz1234";
    const clean = sanitizeTerminalText(raw);
    expect(clean).not.toContain("\x1b[32m");
    expect(clean).not.toContain("ghp_1234567890");
  });

  test("appStore preserves composerDraft across overlay open/close and handles state transitions", () => {
    const store = createAppStore({
      activeSessionId: "session_test",
      activeWorkspace: process.cwd(),
      activeModel: "Fake: test",
      toolCount: 5
    });

    store.actions.setComposerDraft("Keep my draft");
    store.actions.openOverlay("help");
    expect(store.state.activeOverlay).toBe("help");
    expect(store.state.composerDraft).toBe("Keep my draft");

    store.actions.closeOverlay();
    expect(store.state.activeOverlay).toBe("none");
    expect(store.state.composerDraft).toBe("Keep my draft");

    store.actions.applyRuntimeEvent({ type: "run.started", runId: "r1", sessionId: "session_test" });
    expect(store.state.runtimeStatus).toBe("Thinking");

    store.actions.applyRuntimeEvent({ type: "assistant.delta", runId: "r1", text: "Hello " });
    store.actions.applyRuntimeEvent({ type: "assistant.delta", runId: "r1", text: "world" });
    expect(store.state.messages.length).toBe(1);
    expect(store.state.messages[0].content).toBe("Hello world");

    store.actions.applyRuntimeEvent({
      type: "tool.started",
      runId: "r1",
      callId: "c1",
      name: "glob",
      summary: "*.ts"
    });
    expect(store.state.runtimeStatus).toBe("Running tools");
    expect(store.state.toolActivities[0].state).toBe("running");

    store.actions.applyRuntimeEvent({
      type: "tool.completed",
      runId: "r1",
      callId: "c1",
      durationMs: 12,
      preview: "a.ts"
    });
    expect(store.state.toolActivities[0].state).toBe("succeeded");

    store.actions.applyRuntimeEvent({
      type: "run.completed",
      runId: "r1",
      totalTokens: 42,
      tokenThreshold: 8000
    });
    expect(store.state.runtimeStatus).toBe("Ready");
    expect(store.state.tokenUsage.used).toBe(42);
  });

  test("TerminalLifecycle restores renderer, raw mode, and terminal escape state idempotently", () => {
    let destroyed = 0;
    let rawModeCalls: boolean[] = [];
    let written = "";

    const lifecycle = new TerminalLifecycle({
      stdout: {
        isTTY: true,
        write: ((chunk: string) => {
          written += chunk;
          return true;
        }) as any
      },
      stdin: {
        isTTY: true,
        setRawMode: ((mode: boolean) => {
          rawModeCalls.push(mode);
        }) as any
      }
    });

    lifecycle.attachRenderer({
      destroy: () => {
        destroyed++;
      }
    });

    lifecycle.restore();
    lifecycle.restore(); // second call must be a no-op

    expect(destroyed).toBe(1);
    expect(rawModeCalls).toEqual([false]);
    expect(written).toContain("\x1b[?25h");
    expect(written).toContain("\x1b[?1049l");
    expect(lifecycle.isCleanedUp()).toBe(true);
  });

  test("App renders shell, handles resize, and streams prompt through real Agent", async () => {
    const fakeClient = new FakeChatClient("Streamed response from fake agent");
    const policyEngine = new PolicyEngine();
    const mcpRegistry = new McpServerRegistry([], undefined as any);
    const mcpManager = new McpManager({ registry: mcpRegistry, policyEngine });
    const agent = new Agent({
      client: fakeClient,
      policyEngine,
      mcpManager,
      silent: true
    });

    const runtime = {
      cwd: process.cwd(),
      agent,
      providerRegistry: new ProviderRegistry(process.cwd()),
      policyEngine,
      mcpRegistry,
      mcpManager,
      availableModels: [
        {
          id: "fake:model",
          label: "Fake: model",
          provider: "fake",
          model: "model",
          buildClient: () => fakeClient
        }
      ],
      activeModel: {
        id: "fake:model",
        label: "Fake: model",
        provider: "fake",
        model: "model",
        buildClient: () => fakeClient
      },
      sessionId: "session_phase1_test",
      mcpSummary: { connected: [], failed: [], toolCount: 0 }
    };

    const store = createAppStore({
      activeSessionId: runtime.sessionId,
      activeWorkspace: runtime.cwd,
      activeModel: runtime.activeModel.label,
      toolCount: 10
    });

    const controller = new ApplicationController(runtime, store);

    const setup = await testRender(() => <App controller={controller} />, {
      width: 90,
      height: 28
    });

    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("CODING-HARNESS");
    expect(frame).toContain("Ready");
    expect(frame).toContain("Type a prompt below");

    // Submit prompt through real Agent
    await controller.submitPrompt("Hello agent");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Hello agent");
    expect(frame).toContain("Streamed response from fake agent");
    expect(frame).not.toContain("secret chain of thought");

    // Resize below minimum threshold
    setup.resize(30, 10);
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Terminal too small");

    // Resize back to normal
    setup.resize(90, 28);
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Streamed response from fake agent");

    setup.renderer.destroy();
  });
});
