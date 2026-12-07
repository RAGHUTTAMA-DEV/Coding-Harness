import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { testRender } from "@opentui/solid";
import { Agent } from "../../agent";
import { ChatModelClient, Message, ToolCall, ToolDefinition } from "../../client";
import { PolicyEngine } from "../../guardrails/policyEngine";
import { McpManager } from "../../mcp/manager";
import { McpServerRegistry } from "../../mcp/serverRegistry";
import { ProviderRegistry } from "../../providers/registry";
import { Session, SessionStore, loadEntriesFromFile } from "../../session/sessionStore";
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
    const reply = `Echo: ${last}`;
    onChunk({ content: reply, thinking: "", toolCalls: [] });
    return { role: "assistant", content: reply };
  }
}

function createController(sessionId: string) {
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
    sessionId,
    mcpSummary: { connected: [], failed: [], toolCount: 0 }
  };

  const store = createAppStore({
    activeSessionId: sessionId,
    activeWorkspace: runtime.cwd,
    activeModel: runtime.activeModel.label,
    toolCount: 4
  });

  return { agent, controller: new ApplicationController(runtime, store) };
}

describe("Phase 3 — Session Browser & Session Correctness", () => {
  let tempHome: string;
  let origHome: string | undefined;
  let origUserProfile: string | undefined;

  beforeEach(() => {
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "harness-phase3-"));
    origHome = process.env.HOME;
    origUserProfile = process.env.USERPROFILE;
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
  });

  afterEach(() => {
    process.env.HOME = origHome;
    process.env.USERPROFILE = origUserProfile;
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  test("create, persist, list, and atomically switch sessions", async () => {
    const { controller } = createController("sess_alpha");
    await controller.submitPrompt("First alpha question");
    expect(controller.store.state.messages.some((m) => m.content === "Echo: First alpha question")).toBe(true);

    // Start new session without deleting sess_alpha
    const betaId = controller.startNewSession();
    expect(controller.store.state.activeSessionId).toBe(betaId);
    expect(controller.agentAdapter.getHistory().length).toBe(0);

    await controller.submitPrompt("Beta question");

    const list = await controller.sessionService.listSessions("current");
    expect(list.some((s) => s.id === "sess_alpha" && s.title.includes("First alpha"))).toBe(true);
    expect(list.some((s) => s.id === betaId)).toBe(true);

    // Switch back to sess_alpha atomically
    const switched = await controller.switchSession("sess_alpha");
    expect(switched).toBe(true);
    expect(controller.store.state.activeSessionId).toBe("sess_alpha");
    expect(controller.agentAdapter.getHistory().some((m) => m.content === "First alpha question")).toBe(true);
  });

  test("failed or corrupted session load retains prior active session", async () => {
    const { controller } = createController("sess_valid");
    await controller.submitPrompt("Valid message");

    // Write a completely corrupted session file
    const dir = SessionStore.getSessionsDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "sess_corrupt.jsonl"), "not-valid-json{{{", "utf-8");

    const missingOk = await controller.switchSession("sess_does_not_exist");
    expect(missingOk).toBe(false);
    expect(controller.store.state.activeSessionId).toBe("sess_valid");

    const corruptOk = await controller.switchSession("sess_corrupt");
    expect(corruptOk).toBe(false);
    expect(controller.store.state.activeSessionId).toBe("sess_valid");
    expect(controller.store.state.messages.at(-1)?.content).toContain("Failed to load session");
  });

  test("handles empty valid session and preserves branched session trees", async () => {
    const dir = SessionStore.getSessionsDir();
    fs.mkdirSync(dir, { recursive: true });

    // Empty valid session
    const emptyPath = path.join(dir, "sess_empty.jsonl");
    const emptySess = new Session(emptyPath, {
      version: 3,
      sessionId: "sess_empty",
      cwd: process.cwd(),
      createdAt: new Date().toISOString()
    });
    emptySess.flush();

    // Branched session
    const branchPath = path.join(dir, "sess_branched.jsonl");
    const branchSess = new Session(branchPath, {
      version: 3,
      sessionId: "sess_branched",
      cwd: process.cwd(),
      createdAt: new Date().toISOString()
    });
    branchSess.appendMessage({ role: "user", content: "Root prompt" });
    const rootId = branchSess.leafId!;
    branchSess.appendMessage({ role: "assistant", content: "Branch A" });
    branchSess.branch(rootId);
    branchSess.appendMessage({ role: "assistant", content: "Branch B" });
    branchSess.flush();

    const { controller } = createController("sess_start");
    expect(await controller.switchSession("sess_empty")).toBe(true);
    expect(controller.store.state.activeSessionId).toBe("sess_empty");
    expect(controller.agentAdapter.getHistory().length).toBe(0);

    const list = await controller.sessionService.listSessions("current");
    const branchedMeta = list.find((s) => s.id === "sess_branched");
    expect(branchedMeta?.hasBranches).toBe(true);

    expect(await controller.switchSession("sess_branched")).toBe(true);
    // Switching must NOT flatten the existing branches in the JSONL file
    const { entries } = loadEntriesFromFile(branchPath);
    expect(entries.length).toBe(3);
  });

  test("deleteSessionWithConfirmation requires confirmation and resets active session if deleted", async () => {
    const { controller } = createController("sess_to_delete");
    await controller.submitPrompt("Will be deleted");

    // Cancel delete
    const cancelPromise = controller.deleteSessionWithConfirmation("sess_to_delete");
    expect(controller.store.state.activeOverlay).toBe("confirm");
    controller.resolvePendingConfirmation(false);
    expect(await cancelPromise).toBe(false);
    expect((await controller.sessionService.listSessions("current")).some((s) => s.id === "sess_to_delete")).toBe(true);

    // Confirm delete
    const confirmPromise = controller.deleteSessionWithConfirmation("sess_to_delete");
    expect(controller.store.state.activeOverlay).toBe("confirm");
    controller.resolvePendingConfirmation(true);
    expect(await confirmPromise).toBe(true);
    expect((await controller.sessionService.listSessions("current")).some((s) => s.id === "sess_to_delete")).toBe(false);
    expect(controller.store.state.activeSessionId).not.toBe("sess_to_delete");
  });

  test("legacy v1 .json session migrates and loads cleanly", async () => {
    const dir = SessionStore.getSessionsDir();
    fs.mkdirSync(dir, { recursive: true });
    const legacyMessages: Message[] = [
      { role: "user", content: "Legacy v1 question" },
      { role: "assistant", content: "Legacy v1 answer" }
    ];
    fs.writeFileSync(path.join(dir, "sess_legacy.json"), JSON.stringify(legacyMessages), "utf-8");

    const { controller } = createController("sess_current");
    const ok = await controller.switchSession("sess_legacy");
    expect(ok).toBe(true);
    expect(controller.agentAdapter.getHistory().length).toBe(2);
    expect(controller.agentAdapter.getHistory()[0].content).toBe("Legacy v1 question");
  });

  test("SessionPicker overlay renders sessions via testRender", async () => {
    await SessionStore.saveSession("sess_ui_test", [
      { role: "user", content: "UI session title" },
      { role: "assistant", content: "UI reply" }
    ]);

    const { controller } = createController("sess_ui_test");
    const setup = await testRender(() => <App controller={controller} />, {
      width: 100,
      height: 28
    });

    controller.openOverlay("sessions");
    await setup.renderOnce();
    // Wait a tick for onMount async listSessions
    await new Promise((r) => setTimeout(r, 30));
    await setup.renderOnce();

    const frame = setup.captureCharFrame();
    expect(frame).toContain("Sessions");
    expect(frame).toContain("UI session title");

    controller.closeOverlay();
    setup.renderer.destroy();
  });
});
