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
import { SessionStore } from "../../session/sessionStore";
import { App } from "../app/App";
import { ApplicationController } from "../services/applicationController";
import {
  DEFAULT_TUI_SETTINGS,
  loadUserSettings,
  saveUserSettings,
  validateUserSettings
} from "../services/settingsService";
import { createAppStore } from "../state/appStore";
import { resolveTheme } from "../theme";

class NoopClient implements ChatModelClient {
  async chatStream(
    _messages: Message[],
    _tools: ToolDefinition[],
    _onChunk: (chunk: { content: string; thinking: string; toolCalls: ToolCall[] }) => void
  ): Promise<Message> {
    return { role: "assistant", content: "ok" };
  }
}

function createPhase7Controller(cwd: string) {
  const client = new NoopClient();
  const policyEngine = new PolicyEngine();
  const mcpRegistry = new McpServerRegistry(
    [
      {
        id: "duckduckgo",
        name: "DuckDuckGo",
        command: "node",
        args: ["ddg.js"],
        disabled: false
      }
    ],
    undefined as any
  );
  const mcpManager = new McpManager({ registry: mcpRegistry, policyEngine });
  const agent = new Agent({ client, policyEngine, mcpManager, cwd, silent: true });

  const runtime = {
    cwd,
    agent,
    providerRegistry: new ProviderRegistry(cwd),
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
    sessionId: "session_phase7",
    mcpSummary: { connected: [], failed: [], toolCount: 0 }
  };

  const store = createAppStore({
    activeSessionId: runtime.sessionId,
    activeWorkspace: cwd,
    activeModel: runtime.activeModel.label,
    toolCount: 8
  });

  return new ApplicationController(runtime, store);
}

describe("Phase 7 — MCP Manager, Themes, Settings, and Diagnostics", () => {
  let tempDir: string;
  let tempHome: string;
  let origHome: string | undefined;
  let origUserProfile: string | undefined;
  let origCwd: string;

  beforeEach(() => {
    origCwd = process.cwd();
    origHome = process.env.HOME;
    origUserProfile = process.env.USERPROFILE;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-phase7-ws-"));
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "harness-phase7-home-"));
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
  });

  afterEach(() => {
    process.chdir(origCwd);
    process.env.HOME = origHome;
    process.env.USERPROFILE = origUserProfile;
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  test("settingsService validates, persists, and falls back safely on malformed config", () => {
    expect(validateUserSettings(null)).toEqual(DEFAULT_TUI_SETTINGS);
    expect(validateUserSettings({ theme: "neon", showToolDetails: "yes" })).toEqual(
      DEFAULT_TUI_SETTINGS
    );

    const customPath = path.join(tempHome, ".harness", "tui-settings.json");
    saveUserSettings({ theme: "light", showToolDetails: true, sessionScope: "all" }, customPath);
    expect(loadUserSettings(customPath)).toEqual({
      theme: "light",
      showToolDetails: true,
      sessionScope: "all"
    });

    fs.writeFileSync(customPath, "{broken json", "utf-8");
    expect(loadUserSettings(customPath)).toEqual(DEFAULT_TUI_SETTINGS);
  });

  test("resolveTheme supports dark, light, and NO_COLOR", () => {
    const origNoColor = process.env.NO_COLOR;
    delete process.env.NO_COLOR;
    try {
      expect(resolveTheme("dark").name).toBe("dark");
      expect(resolveTheme("light").name).toBe("light");
      process.env.NO_COLOR = "1";
      expect(resolveTheme("light").name).toBe("no-color");
    } finally {
      if (origNoColor !== undefined) process.env.NO_COLOR = origNoColor;
      else delete process.env.NO_COLOR;
    }
  });

  test("/theme, /clear, /export, and /compact work safely", async () => {
    const controller = createPhase7Controller(tempDir);

    await controller.submitPrompt("/theme light");
    expect(controller.store.state.theme).toBe("light");

    await SessionStore.saveSession("session_phase7", [
      { role: "user", content: "Saved question" },
      { role: "assistant", content: "Saved answer" }
    ]);
    controller.store.actions.addUserMessage("Visible message with ghp_1234567890abcdefghijklmnopqrstuvwxyz1234");

    // Export blocks path traversal and redacts secrets on valid export
    await controller.submitPrompt("/export ../escape.md");
    expect(controller.store.state.messages.at(-1)?.content).toContain("Export blocked");

    await controller.submitPrompt("/export transcript.md");
    const exported = fs.readFileSync(path.join(tempDir, "transcript.md"), "utf-8");
    expect(exported).toContain("Visible message");
    expect(exported).not.toContain("ghp_1234567890");

    // /clear clears visible messages without deleting saved session
    await controller.submitPrompt("/clear");
    expect(controller.store.state.messages.length).toBe(1); // just the system note
    const persisted = await SessionStore.loadSession("session_phase7");
    expect(persisted.length).toBe(2);

    // /compact runs without error
    await controller.submitPrompt("/compact");
    expect(controller.store.state.messages.at(-1)?.content).toContain("Context");
  });

  test("McpManager, ThemePicker, and DebugDialog render via testRender with secret redaction", async () => {
    const controller = createPhase7Controller(tempDir);
    controller.store.actions.applyRuntimeEvent({
      type: "run.failed",
      runId: "r1",
      message: "Auth failed for key sk-ant-api03-12345678901234567890"
    });

    const setup = await testRender(() => <App controller={controller} />, {
      width: 100,
      height: 28
    });

    await controller.submitPrompt("/mcp");
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("MCP Server Manager");
    expect(frame).toContain("duckduckgo");
    expect(frame).toContain("DISCONNECTED");

    controller.closeOverlay();
    await controller.submitPrompt("/theme");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Select Theme");
    expect(frame).toContain("Dark (Default)");

    controller.closeOverlay();
    await controller.submitPrompt("/debug");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Sanitized Diagnostics");
    expect(frame).not.toContain("sk-ant-api03-12345678901234567890");

    controller.closeOverlay();
    setup.renderer.destroy();
  });
});
