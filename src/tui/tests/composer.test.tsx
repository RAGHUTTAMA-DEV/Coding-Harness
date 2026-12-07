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
import { App } from "../app/App";
import { ApplicationController } from "../services/applicationController";
import { openExternalEditor, parseEditorCommand } from "../services/editorService";
import { WorkspaceService } from "../services/workspaceService";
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

function createPhase5Controller(cwd: string) {
  const client = new NoopClient();
  const policyEngine = new PolicyEngine();
  const mcpRegistry = new McpServerRegistry([], undefined as any);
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
    sessionId: "session_phase5",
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

describe("Phase 5 — Composer Intelligence", () => {
  let tempDir: string;
  let origCwd: string;

  beforeEach(() => {
    origCwd = process.cwd();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-phase5-"));
    fs.mkdirSync(path.join(tempDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(tempDir, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "src", "app.ts"), "line1\nline2\nline3\nline4\n", "utf-8");
    fs.writeFileSync(path.join(tempDir, ".env"), "SECRET=abc123\n", "utf-8");
    fs.writeFileSync(path.join(tempDir, "node_modules", "pkg", "index.js"), "ignored\n", "utf-8");
  });

  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test("WorkspaceService searchFiles respects ignores and excludes sensitive files", () => {
    const ws = new WorkspaceService(tempDir);
    const all = ws.searchFiles("", 20);
    expect(all).toContain("src/app.ts");
    expect(all.some((f) => f.includes("node_modules"))).toBe(false);
    expect(all.some((f) => f.includes(".env"))).toBe(false);

    const filtered = ws.searchFiles("app", 10);
    expect(filtered).toEqual(["src/app.ts"]);
  });

  test("WorkspaceService resolveMentions supports line ranges and blocks traversal and .env", async () => {
    const ws = new WorkspaceService(tempDir);
    const res = await ws.resolveMentions(
      "Check @src/app.ts#2-3 and @../outside.txt and @.env"
    );

    expect(res.attachedFiles).toEqual(["src/app.ts"]);
    expect(res.prompt).toContain('<attached_file path="src/app.ts" lines="2-3">');
    expect(res.prompt).toContain("line2\nline3");
    expect(res.prompt).not.toContain("line1");
    expect(res.prompt).not.toContain("SECRET=abc123");
    expect(res.errors.some((e) => e.includes("Blocked @../outside.txt"))).toBe(true);
    expect(res.errors.some((e) => e.includes("Blocked @.env"))).toBe(true);
  });

  test("Guarded ! shell mode enforces PolicyEngine for allow, deny, and ask", async () => {
    const controller = createPhase5Controller(tempDir);

    // Safe command allowed
    const ok = await controller.runShellCommand("echo hello-phase5");
    expect(ok).toBe(true);
    expect(controller.store.state.toolActivities.at(-1)?.state).toBe("succeeded");

    // Dangerous command blocked by PolicyEngine
    const blocked = await controller.runShellCommand("rm -rf /");
    expect(blocked).toBe(false);
    expect(controller.store.state.toolActivities.at(-1)?.state).toBe("denied");

    // ASK command prompts approval and respects denial
    const askPromise = controller.runShellCommand("npm install left-pad");
    await new Promise((r) => setTimeout(r, 20));
    expect(controller.store.state.activeOverlay).toBe("approval");
    controller.resolvePendingApproval(false);
    expect(await askPromise).toBe(false);
    expect(controller.store.state.toolActivities.at(-1)?.state).toBe("denied");
  });

  test("External editor parses quoted paths, preserves draft on failure, and cleans temp file", () => {
    const parsed = parseEditorCommand('"C:\\Program Files\\Editor\\edit.exe" --wait');
    expect(parsed.command).toBe("C:\\Program Files\\Editor\\edit.exe");
    expect(parsed.args).toEqual(["--wait"]);

    let seenTempFile = "";
    const failRes = openExternalEditor("original draft", {
      editorCommand: "fake-editor",
      tempDir,
      runner: (_cmd, args) => {
        seenTempFile = args[0];
        fs.writeFileSync(seenTempFile, "corrupted partial", "utf-8");
        return { status: 1 };
      }
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.content).toBe("original draft");
    expect(fs.existsSync(seenTempFile)).toBe(false);

    const okRes = openExternalEditor("original draft", {
      editorCommand: "fake-editor",
      tempDir,
      runner: (_cmd, args) => {
        seenTempFile = args[0];
        fs.writeFileSync(seenTempFile, "updated draft", "utf-8");
        return { status: 0 };
      }
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.content).toBe("updated draft");
    expect(fs.existsSync(seenTempFile)).toBe(false);
  });

  test("MentionSuggestions renders in App via testRender and history navigates", async () => {
    const controller = createPhase5Controller(tempDir);
    const setup = await testRender(() => <App controller={controller} />, {
      width: 90,
      height: 28
    });

    controller.store.actions.setComposerDraft("Inspect @app");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("@src/app.ts");

    await controller.submitPrompt("!echo hist-1");
    controller.navigateHistory("prev");
    expect(controller.store.state.composerDraft).toBe("!echo hist-1");
    controller.navigateHistory("next");
    expect(controller.store.state.composerDraft).toBe("");

    setup.renderer.destroy();
  });
});
