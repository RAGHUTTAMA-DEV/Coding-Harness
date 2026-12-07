import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Agent } from "../../agent";
import { ChatModelClient, Message, ToolCall, ToolDefinition } from "../../client";
import { PolicyEngine } from "../../guardrails/policyEngine";
import { McpManager } from "../../mcp/manager";
import { McpServerRegistry } from "../../mcp/serverRegistry";
import { ProviderRegistry } from "../../providers/registry";
import { App } from "../app/App";
import { renderMarkdownToLines } from "../renderers/markdown";
import { ApplicationController } from "../services/applicationController";
import { createAppStore } from "../state/appStore";

class NoopClient implements ChatModelClient {
  async chatStream(
    _messages: Message[],
    _tools: ToolDefinition[],
    _onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void
  ): Promise<Message> {
    return { role: "assistant", content: "ok" };
  }
}

function createPhase6Controller() {
  const client = new NoopClient();
  const policyEngine = new PolicyEngine();
  const mcpRegistry = new McpServerRegistry([], undefined as any);
  const mcpManager = new McpManager({ registry: mcpRegistry, policyEngine });
  const agent = new Agent({ client, policyEngine, mcpManager, silent: true });

  const runtime = {
    cwd: process.cwd(),
    agent,
    providerRegistry: new ProviderRegistry(process.cwd()),
    policyEngine,
    mcpRegistry,
    mcpManager,
    availableModels: [
      {
        id: "noop:1",
        label: "Noop: 1",
        provider: "noop",
        model: "1",
        buildClient: () => client
      }
    ],
    activeModel: {
      id: "noop:1",
      label: "Noop: 1",
      provider: "noop",
      model: "1",
      buildClient: () => client
    },
    sessionId: "session_phase6",
    mcpSummary: { connected: [], failed: [], toolCount: 0 }
  };

  const store = createAppStore({
    activeSessionId: runtime.sessionId,
    activeWorkspace: runtime.cwd,
    activeModel: runtime.activeModel.label,
    toolCount: 8
  });

  return new ApplicationController(runtime, store);
}

describe("Phase 6 — Tool Activity, Markdown, and Diffs", () => {
  test("renderMarkdownToLines renders headings, lists, blockquotes, streaming code, and narrow/wide tables", () => {
    const md = [
      "# Title",
      "",
      "A paragraph that wraps cleanly across lines when width is constrained.",
      "",
      "- Item one",
      "> Quoted note",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "| Name | Status |",
      "| --- | --- |",
      "| Auth | Ready |"
    ].join("\n");

    const wide = renderMarkdownToLines(md, 80).join("\n");
    expect(wide).toContain("# Title");
    expect(wide).toContain("• Item one");
    expect(wide).toContain("│ Quoted note");
    expect(wide).toContain("┌─ ts");
    expect(wide).toContain("const x = 1;");
    expect(wide).toContain("Name | Status");

    const narrow = renderMarkdownToLines(md, 40).join("\n");
    expect(narrow).toContain("• Name: Auth | Status: Ready");

    // Partial unclosed streaming code block
    const streaming = renderMarkdownToLines("```python\nprint('hi')", 80).join("\n");
    expect(streaming).toContain("┌─ python (streaming)");
    expect(streaming).toContain("print('hi')");
  });

  test("/details toggles expanded tool arguments and output preview in App", async () => {
    const controller = createPhase6Controller();
    controller.store.actions.applyRuntimeEvent({
      type: "tool.started",
      runId: "r1",
      callId: "c1",
      name: "read_file",
      summary: "src/agent.ts",
      argsSummary: '{"path":"src/agent.ts"}'
    });
    controller.store.actions.applyRuntimeEvent({
      type: "tool.completed",
      runId: "r1",
      callId: "c1",
      durationMs: 14,
      preview: "export class Agent {}"
    });

    const setup = await testRender(() => <App controller={controller} />, {
      width: 90,
      height: 28
    });

    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("read_file");
    expect(frame).toContain("14 ms");
    expect(frame).not.toContain('args: {"path":"src/agent.ts"}');

    await controller.submitPrompt("/details");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain('args: {"path":"src/agent.ts"}');
    expect(frame).toContain("export class Agent {}");

    setup.renderer.destroy();
  });

  test("ApprovalCard renders pending diff and /diff opens DiffViewer", async () => {
    const controller = createPhase6Controller();
    const setup = await testRender(() => <App controller={controller} />, {
      width: 90,
      height: 28
    });

    const approvalPromise = controller.requestApproval({
      toolName: "edit_file",
      args: { path: "src/app.ts" },
      risk: "MEDIUM",
      reason: "Edit source file",
      workspaceDir: process.cwd(),
      diffPreview: "- old line\n+ new line"
    });

    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("Permission Request [MEDIUM Risk]");
    expect(frame).toContain("edit_file");
    expect(frame).toContain("+ new line");

    controller.resolvePendingApproval(false);
    expect(await approvalPromise).toBe(false);

    await controller.submitPrompt("/diff");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Workspace Diff Viewer");

    controller.closeOverlay();
    setup.renderer.destroy();
  });
});
