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

class StubClient implements ChatModelClient {
  constructor(private readonly name: string) {}
  async chatStream(
    _messages: Message[],
    _tools: ToolDefinition[],
    _onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void
  ): Promise<Message> {
    return { role: "assistant", content: `from ${this.name}` };
  }
  getContextWindow(): number {
    return 16_000;
  }
}

function createPhase4Controller() {
  const clientA = new StubClient("A");
  const policyEngine = new PolicyEngine();
  const mcpRegistry = new McpServerRegistry([], undefined as any);
  const mcpManager = new McpManager({ registry: mcpRegistry, policyEngine });
  const agent = new Agent({ client: clientA, policyEngine, mcpManager, silent: true });

  const registry = new ProviderRegistry(process.cwd());
  const availableModels = [
    {
      id: "ollama:qwen3:14b",
      label: "Ollama: qwen3:14b",
      provider: "ollama",
      model: "qwen3:14b",
      buildClient: () => clientA
    },
    {
      id: "gemini:gemini-2.5-flash",
      label: "Gemini: gemini-2.5-flash",
      provider: "gemini",
      model: "gemini-2.5-flash",
      buildClient: () => {
        throw new Error("Missing GEMINI_API_KEY");
      }
    }
  ];

  const runtime = {
    cwd: process.cwd(),
    agent,
    providerRegistry: registry,
    policyEngine,
    mcpRegistry,
    mcpManager,
    availableModels,
    activeModel: availableModels[0],
    sessionId: "session_phase4",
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

describe("Phase 4 — Model and Agent Pickers", () => {
  test("ModelService enumerates, groups by provider, and detects missing credentials without leaking secrets", () => {
    const origKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      const { controller } = createPhase4Controller();
      const models = controller.modelService.listModels();
      expect(models.length).toBe(2);

      const grouped = controller.modelService.groupByProvider(models);
      expect(grouped.map((g) => g.provider)).toEqual(["ollama", "gemini"]);

      const gemini = models.find((m) => m.provider === "gemini");
      expect(gemini?.configured).toBe(false);
      expect(gemini?.missingCredentialEnv).toBe("GEMINI_API_KEY");
    } finally {
      if (origKey !== undefined) process.env.GEMINI_API_KEY = origKey;
    }
  });

  test("failed model switch preserves current active model", async () => {
    const { controller } = createPhase4Controller();
    const brokenChoice = controller.runtime.availableModels[1];
    const ok = await controller.switchModel(brokenChoice);
    expect(ok).toBe(false);
    expect(controller.store.state.activeModel).toBe("Ollama: qwen3:14b");
    expect(controller.store.state.messages.at(-1)?.content).toContain("Failed to switch model");
  });

  test("AgentService lists only wired roles and role switching preserves session history and guardrails", () => {
    const { agent, controller } = createPhase4Controller();
    const roles = controller.agentService.listPrimaryRoles();
    expect(roles.map((r) => r.id)).toEqual(["build", "plan"]);

    agent.setHistory([{ role: "user", content: "Existing message" }]);
    const policyBefore = agent.getPolicyEngine();

    expect(controller.switchAgentRole("plan")).toBe(true);
    expect(agent.isReadOnly()).toBe(true);
    expect(controller.store.state.activeAgentRole).toBe("Plan");
    expect(agent.getHistory().length).toBe(1);
    expect(agent.getPolicyEngine()).toBe(policyBefore);

    expect(controller.switchAgentRole("nonexistent")).toBe(false);
    expect(controller.store.state.activeAgentRole).toBe("Plan");
  });

  test("ModelPicker and AgentPicker render via testRender", async () => {
    const { controller } = createPhase4Controller();
    const setup = await testRender(() => <App controller={controller} />, {
      width: 100,
      height: 28
    });

    controller.openOverlay("models");
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("Select Model");
    expect(frame).toContain("Ollama: qwen3:14b");

    controller.openOverlay("agents");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Select Primary Agent Role");
    expect(frame).toContain("Build");
    expect(frame).toContain("Plan");
    expect(frame).toContain("dispatch_subagent");

    controller.closeOverlay();
    setup.renderer.destroy();
  });
});
