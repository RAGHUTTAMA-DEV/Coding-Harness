import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Agent } from "../../agent";
import { ChatModelClient, Message, ToolCall, ToolDefinition } from "../../client";
import { parseTuiArgs } from "../../cli/tui";
import { PolicyEngine } from "../../guardrails/policyEngine";
import { McpManager } from "../../mcp/manager";
import { McpServerRegistry } from "../../mcp/serverRegistry";
import { ProviderRegistry } from "../../providers/registry";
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

describe("TUI Workspace Directory & /cd", () => {
  let tempDirA: string;
  let tempDirB: string;
  let origCwd: string;

  beforeEach(() => {
    origCwd = process.cwd();
    tempDirA = fs.mkdtempSync(path.join(os.tmpdir(), "harness-cd-a-"));
    tempDirB = fs.mkdtempSync(path.join(os.tmpdir(), "harness-cd-b-"));
    fs.writeFileSync(path.join(tempDirB, "hello-b.ts"), "export const b = 1;\n", "utf-8");
  });

  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tempDirA, { recursive: true, force: true });
    fs.rmSync(tempDirB, { recursive: true, force: true });
  });

  test("parseTuiArgs supports --cwd, -C, and positional directory", () => {
    expect(parseTuiArgs(["--cwd", "C:\\proj"])).toEqual({ cwd: "C:\\proj" });
    expect(parseTuiArgs(["-C", "../other"])).toEqual({ cwd: "../other" });
    expect(parseTuiArgs(["D:\\repo"])).toEqual({ cwd: "D:\\repo" });
    expect(parseTuiArgs([])).toEqual({ cwd: undefined });
  });

  test("/cd switches workspace directory for Agent, WorkspaceService, and store", async () => {
    const client = new NoopClient();
    const policyEngine = new PolicyEngine();
    const mcpRegistry = new McpServerRegistry([], undefined as any);
    const mcpManager = new McpManager({ registry: mcpRegistry, policyEngine });
    const agent = new Agent({ client, policyEngine, mcpManager, cwd: tempDirA, silent: true });

    const runtime = {
      cwd: tempDirA,
      agent,
      providerRegistry: new ProviderRegistry(tempDirA),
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
      sessionId: "session_cd_test",
      mcpSummary: { connected: [], failed: [], toolCount: 0 }
    };

    const store = createAppStore({
      activeSessionId: runtime.sessionId,
      activeWorkspace: tempDirA,
      activeModel: runtime.activeModel.label,
      toolCount: 8
    });

    const controller = new ApplicationController(runtime, store);

    await controller.submitPrompt(`/cd "${tempDirB}"`);
    expect(controller.runtime.cwd).toBe(path.resolve(tempDirB));
    expect(controller.store.state.activeWorkspace).toBe(path.resolve(tempDirB));
    expect(agent.getCwd()).toBe(path.resolve(tempDirB));
    expect(controller.workspaceService.searchFiles("", 10)).toContain("hello-b.ts");
    expect(controller.store.state.messages.at(-1)?.content).toContain("hello-b.ts");
    expect(controller.workspaceService.searchDirectories("", 10)).toContain("..");

    // Non-existent directory preserves current workspace
    await controller.submitPrompt("/cd ./does-not-exist-123");
    expect(controller.runtime.cwd).toBe(path.resolve(tempDirB));
    expect(controller.store.state.messages.at(-1)?.content).toContain("Directory does not exist");
  });
});
