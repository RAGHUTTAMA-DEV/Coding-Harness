import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Agent } from "../../agent";
import { ChatModelClient, Message, ToolCall, ToolDefinition } from "../../client";
import { PolicyEngine } from "../../guardrails/policyEngine";
import { McpManager } from "../../mcp/manager";
import { McpServerRegistry } from "../../mcp/serverRegistry";
import { ProviderRegistry } from "../../providers/registry";
import { App } from "../app/App";
import { CommandExecutor } from "../commands/executor";
import { parseSlashCommand } from "../commands/parser";
import { CommandRegistry } from "../commands/registry";
import { ApplicationController } from "../services/applicationController";
import { createAppStore } from "../state/appStore";

class DummyClient implements ChatModelClient {
  async chatStream(
    _messages: Message[],
    _tools: ToolDefinition[],
    _onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void
  ): Promise<Message> {
    return { role: "assistant", content: "ok" };
  }
}

function createTestController() {
  const client = new DummyClient();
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
        id: "dummy:1",
        label: "Dummy: 1",
        provider: "dummy",
        model: "1",
        buildClient: () => client
      },
      {
        id: "dummy:2",
        label: "Dummy: 2",
        provider: "dummy",
        model: "2",
        buildClient: () => client
      }
    ],
    activeModel: {
      id: "dummy:1",
      label: "Dummy: 1",
      provider: "dummy",
      model: "1",
      buildClient: () => client
    },
    sessionId: "session_cmd_test",
    mcpSummary: { connected: [], failed: [], toolCount: 0 }
  };

  const store = createAppStore({
    activeSessionId: runtime.sessionId,
    activeWorkspace: runtime.cwd,
    activeModel: runtime.activeModel.label,
    toolCount: 8
  });

  return {
    agent,
    controller: new ApplicationController(runtime, store)
  };
}

describe("Phase 2 — Command Parser, Registry, Executor, and Palette", () => {
  test("parseSlashCommand handles normal prompts, aliases, quoted args, and syntax errors", () => {
    expect(parseSlashCommand("")).toEqual({ kind: "not-command" });
    expect(parseSlashCommand("explain this function")).toEqual({ kind: "not-command" });

    const partial = parseSlashCommand("/mod");
    expect(partial).toEqual({
      kind: "parsed",
      command: {
        commandName: "mod",
        args: [],
        rawArgs: "",
        rawInput: "/mod"
      }
    });

    const quoted = parseSlashCommand('/snapshot create "before \\"v3\\" refactor" extra');
    expect(quoted.kind).toBe("parsed");
    if (quoted.kind === "parsed") {
      expect(quoted.command.commandName).toBe("snapshot");
      expect(quoted.command.args).toEqual(["create", 'before "v3" refactor', "extra"]);
    }

    const unclosed = parseSlashCommand('/snapshot create "unclosed');
    expect(unclosed.kind).toBe("error");
    if (unclosed.kind === "error") {
      expect(unclosed.rawInput).toBe('/snapshot create "unclosed');
    }
  });

  test("CommandRegistry detects duplicate IDs, names, and aliases", () => {
    const registry = new CommandRegistry();
    registry.register({
      id: "alpha",
      name: "alpha",
      aliases: ["a"],
      description: "Alpha command",
      category: "Session",
      execute: async () => {}
    });

    expect(() =>
      registry.register({
        id: "alpha",
        name: "beta",
        description: "Dup ID",
        category: "Session",
        execute: async () => {}
      })
    ).toThrow();

    expect(() =>
      registry.register({
        id: "beta",
        name: "alpha",
        description: "Dup name",
        category: "Session",
        execute: async () => {}
      })
    ).toThrow();

    expect(() =>
      registry.register({
        id: "gamma",
        name: "gamma",
        aliases: ["a"],
        description: "Dup alias",
        category: "Session",
        execute: async () => {}
      })
    ).toThrow();

    expect(registry.resolve("a")?.id).toBe("alpha");
    expect(registry.resolve("/ALPHA")?.id).toBe("alpha");
  });

  test("CommandExecutor enforces busy state, availability, confirmation, and unknown suggestions", async () => {
    const { agent, controller } = createTestController();
    const registry = new CommandRegistry();
    let executedCount = 0;

    registry.register({
      id: "safe",
      name: "safe",
      description: "Always allowed",
      category: "Session",
      canRunWhileBusy: true,
      execute: async () => {
        executedCount++;
      }
    });

    registry.register({
      id: "danger",
      name: "danger",
      description: "Needs confirmation",
      category: "Workspace",
      canRunWhileBusy: false,
      requiresConfirmation: true,
      execute: async () => {
        executedCount++;
      }
    });

    const executor = new CommandExecutor(registry);

    // Unknown command reports closest match
    const unknown = await executor.tryExecuteInput(controller, "/dange");
    expect(unknown.executed).toBe(false);
    expect(controller.store.state.messages.at(-1)?.content).toContain("/danger");

    // Busy state blocks non-busy-safe command
    agent.isRunning = true;
    const blockedBusy = await executor.tryExecuteInput(controller, "/danger");
    expect(blockedBusy.executed).toBe(false);
    expect(controller.store.state.messages.at(-1)?.content).toContain("while the agent is active");

    const allowedBusy = await executor.tryExecuteInput(controller, "/safe");
    expect(allowedBusy.executed).toBe(true);
    expect(executedCount).toBe(1);
    agent.isRunning = false;

    // Confirmation cancelled -> does not execute
    const cancelPromise = executor.tryExecuteInput(controller, "/danger");
    expect(controller.store.state.activeOverlay).toBe("confirm");
    controller.resolvePendingConfirmation(false);
    const cancelledRes = await cancelPromise;
    expect(cancelledRes.executed).toBe(false);
    expect(executedCount).toBe(1);

    // Confirmation accepted -> executes
    const confirmPromise = executor.tryExecuteInput(controller, "/danger");
    expect(controller.store.state.activeOverlay).toBe("confirm");
    controller.resolvePendingConfirmation(true);
    const confirmedRes = await confirmPromise;
    expect(confirmedRes.executed).toBe(true);
    expect(executedCount).toBe(2);
  });

  test("Core commands /new, /mode, /help, /status, and /exit work through ApplicationController", async () => {
    const { controller } = createTestController();
    let exited = false;
    controller.setExitHandler(() => {
      exited = true;
    });

    await controller.submitPrompt("/mode sequential");
    expect(controller.agentAdapter.getToolExecutionMode()).toBe("sequential");
    expect(controller.store.state.executionMode).toBe("sequential");

    await controller.submitPrompt("/help");
    expect(controller.store.state.activeOverlay).toBe("help");
    controller.closeOverlay();

    await controller.submitPrompt("/status");
    expect(controller.store.state.activeOverlay).toBe("status");
    controller.closeOverlay();

    const prevSession = controller.store.state.activeSessionId;
    await controller.submitPrompt("/new");
    expect(controller.store.state.activeSessionId).not.toBe(prevSession);

    await controller.submitPrompt("/exit");
    expect(exited).toBe(true);
  });

  test("SlashSuggestions and CommandPalette render in App via testRender", async () => {
    const { controller } = createTestController();
    const setup = await testRender(() => <App controller={controller} />, {
      width: 90,
      height: 28
    });

    // Simulate typing `/` in composer draft
    controller.store.actions.setComposerDraft("/mo");
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("/models");
    expect(frame).toContain("/mode");

    // Open CommandPalette
    controller.openOverlay("palette");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Command Palette");
    expect(frame).toContain("/help");

    controller.closeOverlay();
    await setup.renderOnce();
    setup.renderer.destroy();
  });
});
