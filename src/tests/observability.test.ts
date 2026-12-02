import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { EventBus, JsonlEventSink } from "../observability";
import { TaskStore } from "../runtime/taskStore";
import { Agent } from "../agent";
import { ChatModelClient } from "../client";
import { PolicyEngine } from "../guardrails/policyEngine";

describe("Durability and Observability (Phase 3)", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-phase3-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("EventBus + JsonlEventSink trace Agent execution and redact secrets", async () => {
    const sink = new JsonlEventSink(tempDir);
    const bus = new EventBus({ sink });

    fs.writeFileSync(path.join(tempDir, "hello.txt"), "hi", "utf-8");

    let step = 0;
    const mockClient: ChatModelClient = {
      getModelName: () => "mock-model-1",
      async chatStream() {
        step++;
        if (step === 1) {
          return {
            role: "assistant",
            content: "Reading",
            tool_calls: [{ id: "tc1", function: { name: "read_file", arguments: { path: "hello.txt" } } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
          };
        }
        return {
          role: "assistant",
          content: "Done",
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }
        };
      }
    };

    const agent = new Agent({
      client: mockClient,
      cwd: tempDir,
      agentId: "run_obs_1",
      policyEngine: new PolicyEngine(),
      eventBus: bus,
      headless: true,
      autoConfirm: true,
      enableVerification: false
    });

    await agent.run("Read hello.txt with key sk-abcdefghijklmnopqrstuvwx123456");

    const { events, skippedCorruptLines } = sink.readEvents("run_obs_1");
    expect(skippedCorruptLines).toBe(0);

    const types = events.map((e) => e.type);
    expect(types).toContain("run.started");
    expect(types).toContain("model.request");
    expect(types).toContain("model.response");
    expect(types).toContain("guardrail.checked");
    expect(types).toContain("tool.started");
    expect(types).toContain("tool.completed");
    expect(types).toContain("run.completed");

    const rawFile = fs.readFileSync(sink.getEventFilePath("run_obs_1"), "utf-8");
    expect(rawFile).not.toContain("sk-abcdefghijklmnopqrstuvwx123456");
    expect(rawFile).toContain("[REDACTED:OpenAI API Key]");
    expect(agent.getLastRunIterations()).toBe(2);
  });

  test("JsonlEventSink.readEvents recovers safely from truncated corrupt tail lines", () => {
    const sink = new JsonlEventSink(tempDir);
    sink.append({
      type: "run.started",
      runId: "corrupt_run",
      timestamp: new Date().toISOString(),
      status: "started"
    });
    fs.appendFileSync(sink.getEventFilePath("corrupt_run"), '{"type":"tool.started","truncat\n', "utf-8");

    const { events, skippedCorruptLines } = sink.readEvents("corrupt_run");
    expect(events.length).toBe(1);
    expect(events[0].type).toBe("run.started");
    expect(skippedCorruptLines).toBe(1);
  });

  test("TaskStore.recoverInterruptedTasks transitions crashed RUNNING task to PAUSED and marks in-flight tools interrupted", () => {
    const store = new TaskStore(tempDir);
    store.saveTask({
      runId: "crashed_run_1",
      state: "RUNNING",
      task: "Long task",
      cwd: tempDir,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      currentIteration: 3,
      budgets: { maxIterations: 20 },
      consumption: { iterations: 3, toolCalls: 2, executionTimeSeconds: 5, tokens: 100, filesChanged: 0 },
      conversationHistory: [],
      filesChanged: [],
      inFlightToolCalls: [
        { id: "t1", tool: "run_command", effect: "external", status: "started", startedAt: new Date().toISOString() }
      ]
    });

    const recovered = store.recoverInterruptedTasks();
    expect(recovered.length).toBe(1);
    expect(recovered[0].state).toBe("PAUSED");
    expect(recovered[0].inFlightToolCalls?.[0].status).toBe("interrupted");
  });
});
