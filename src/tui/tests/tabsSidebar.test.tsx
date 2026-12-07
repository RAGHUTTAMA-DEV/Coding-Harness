import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Agent } from "../../agent";
import { ChatModelClient, Message, ToolCall, ToolDefinition } from "../../client";
import { PolicyEngine } from "../../guardrails/policyEngine";
import { McpManager } from "../../mcp/manager";
import { McpServerRegistry } from "../../mcp/serverRegistry";
import { ProviderRegistry } from "../../providers/registry";
import { App } from "../app/App";
import { ApplicationController } from "../services/applicationController";
import { createAppStore } from "../state/appStore";

class EchoClient implements ChatModelClient {
  async chatStream(
    messages: Message[],
    _tools: ToolDefinition[],
    onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void
  ): Promise<Message> {
    const last = messages.at(-1)?.content || "";
    const reply = `Reply: ${last}`;
    onChunk({ content: reply, thinking: "", toolCalls: [] });
    return { role: "assistant", content: reply };
  }
}

function createPhase8Controller() {
  const client = new EchoClient();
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
        id: "echo:1",
        label: "Echo: 1",
        provider: "echo",
        model: "1",
        buildClient: () => client
      }
    ],
    activeModel: {
      id: "echo:1",
      label: "Echo: 1",
      provider: "echo",
      model: "1",
      buildClient: () => client
    },
    sessionId: "session_tab1",
    mcpSummary: { connected: [], failed: [], toolCount: 0 }
  };

  const store = createAppStore({
    activeSessionId: runtime.sessionId,
    activeWorkspace: runtime.cwd,
    activeModel: runtime.activeModel.label,
    toolCount: 8
  });

  return { agent, controller: new ApplicationController(runtime, store) };
}

describe("Phase 8 — Session Tabs, Contextual Sidebar, and /btw", () => {
  test("session tabs preserve per-tab drafts/history, switch, close, and reopen", async () => {
    const { agent, controller } = createPhase8Controller();

    // Tab 1 has a message and a draft
    await controller.submitPrompt("Tab 1 prompt");
    controller.store.actions.setComposerDraft("Tab 1 draft");
    expect(agent.getHistory().length).toBe(2);

    // Create Tab 2
    const tab2Id = controller.createTab();
    expect(tab2Id).not.toBeNull();
    expect(controller.store.state.tabs.length).toBe(2);
    expect(controller.store.state.composerDraft).toBe("");
    expect(agent.getHistory().length).toBe(0);

    // Switch back to Tab 1
    expect(controller.switchAdjacentTab("prev")).toBe(true);
    expect(controller.store.state.composerDraft).toBe("Tab 1 draft");
    expect(agent.getHistory().length).toBe(2);

    // Switch to Tab 2, close it, then reopen it
    expect(controller.switchAdjacentTab("next")).toBe(true);
    expect(controller.closeCurrentTab()).toBe(true);
    expect(controller.store.state.tabs.length).toBe(1);

    // Cannot close last remaining tab
    expect(controller.closeCurrentTab()).toBe(false);

    // Reopen closed tab
    expect(controller.reopenLastClosedTab()).toBe(true);
    expect(controller.store.state.tabs.length).toBe(2);
  });

  test("/btw asks side question without mutating Agent conversation history", async () => {
    const { agent, controller } = createPhase8Controller();
    await controller.submitPrompt("Main task");
    const historyCountBefore = agent.getHistory().length;

    await controller.submitPrompt("/btw what is 2+2?");
    expect(agent.getHistory().length).toBe(historyCountBefore);
    const lastUiMsg = controller.store.state.messages.at(-1)?.content || "";
    expect(lastUiMsg).toContain("[btw] Q: what is 2+2?");
    expect(lastUiMsg).toContain("Reply: what is 2+2?");
  });

  test("TabBar and responsive Sidebar render at wide width and hide at narrow width", async () => {
    const { controller } = createPhase8Controller();
    controller.createTab();

    const setup = await testRender(() => <App controller={controller} />, {
      width: 120,
      height: 30
    });

    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("Session Context");
    expect(frame).toContain("1: Session 1");
    expect(frame).toContain("2: Session 2");

    // Narrow terminal hides sidebar automatically
    setup.resize(80, 28);
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).not.toContain("Session Context");

    // Wide terminal + /sidebar toggle
    setup.resize(120, 30);
    await controller.submitPrompt("/sidebar");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).not.toContain("Session Context");

    setup.renderer.destroy();
  });
});
