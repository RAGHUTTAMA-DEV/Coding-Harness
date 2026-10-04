import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import {
  BudgetManager,
  StallDetector,
  TaskStore,
  TaskRunner,
  TaskRecord,
  TaskState
} from "../runtime";
import { Agent } from "../agent";
import { ChatModelClient, Message } from "../client";

describe("Long-Running Task Runtime, Execution Budgets & Pause/Resume (Spec §23, §24, §25, §26, §34)", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-test-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  // ─────────────────────────────────────────────────────────────
  // 1. BudgetManager Unit Tests
  // ─────────────────────────────────────────────────────────────
  describe("BudgetManager (Spec §24)", () => {
    test("tracks and enforces maxIterations budget", () => {
      const budgetManager = new BudgetManager({
        budgets: { maxIterations: 3 }
      });

      expect(budgetManager.recordIteration().exceeded).toBe(false);
      expect(budgetManager.recordIteration().exceeded).toBe(false);
      expect(budgetManager.recordIteration().exceeded).toBe(false);

      const check = budgetManager.recordIteration();
      expect(check.exceeded).toBe(true);
      expect(check.reason).toContain("Maximum iteration limit reached");
      expect(budgetManager.isExceeded()).toBe(true);
    });

    test("tracks and enforces maxToolCalls budget", () => {
      const budgetManager = new BudgetManager({
        budgets: { maxToolCalls: 2 }
      });

      expect(budgetManager.recordToolCall(1).exceeded).toBe(false);
      expect(budgetManager.recordToolCall(1).exceeded).toBe(false);

      const check = budgetManager.recordToolCall(1);
      expect(check.exceeded).toBe(true);
      expect(check.reason).toContain("Maximum tool call limit reached");
    });

    test("tracks and enforces maxTokens budget", () => {
      const budgetManager = new BudgetManager({
        budgets: { maxTokens: 1000 }
      });

      expect(budgetManager.recordTokens(500).exceeded).toBe(false);
      const check = budgetManager.recordTokens(1200);
      expect(check.exceeded).toBe(true);
      expect(check.reason).toContain("Maximum token budget reached");
    });

    test("tracks and enforces maxFilesChanged budget", () => {
      const budgetManager = new BudgetManager({
        budgets: { maxFilesChanged: 2 }
      });

      expect(budgetManager.recordFilesChanged(2).exceeded).toBe(false);
      const check = budgetManager.recordFilesChanged(3);
      expect(check.exceeded).toBe(true);
      expect(check.reason).toContain("Maximum files changed limit reached");
    });

    test("preserves historical consumption across pause and resume", () => {
      const budgetManager = new BudgetManager({
        budgets: { maxIterations: 5 },
        initialConsumption: {
          iterations: 3,
          toolCalls: 4,
          tokens: 500,
          filesChanged: 1,
          executionTimeMs: 1500
        }
      });

      const initial = budgetManager.getConsumption();
      expect(initial.iterations).toBe(3);
      expect(initial.toolCalls).toBe(4);

      budgetManager.recordIteration();
      expect(budgetManager.getConsumption().iterations).toBe(4);

      budgetManager.pause();
      budgetManager.resume();
      budgetManager.recordIteration();
      expect(budgetManager.getConsumption().iterations).toBe(5);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. StallDetector Unit Tests
  // ─────────────────────────────────────────────────────────────
  describe("StallDetector (Spec §25)", () => {
    test("detects model response stall", async () => {
      const detector = new StallDetector({
        modelTimeoutMs: 50,
        toolTimeoutMs: 500,
        zeroProgressTimeoutMs: 500
      });

      detector.recordModelRequest();
      expect(detector.checkStall().stalled).toBe(false);

      // Wait beyond model timeout
      await new Promise((r) => setTimeout(r, 60));

      const stall = detector.checkStall();
      expect(stall.stalled).toBe(true);
      expect(stall.reason).toBe("model_timeout");
      expect(stall.message).toContain("Model response timed out");

      // Response received clears stall
      detector.recordModelResponse();
      expect(detector.checkStall().stalled).toBe(false);
    });

    test("detects tool execution stall", async () => {
      const detector = new StallDetector({
        modelTimeoutMs: 500,
        toolTimeoutMs: 50,
        zeroProgressTimeoutMs: 500
      });

      detector.recordToolStart("long_running_tool");
      expect(detector.checkStall().stalled).toBe(false);

      await new Promise((r) => setTimeout(r, 60));

      const stall = detector.checkStall();
      expect(stall.stalled).toBe(true);
      expect(stall.reason).toBe("tool_timeout");
      expect(stall.message).toContain("execution timed out");

      detector.recordToolEnd();
      expect(detector.checkStall().stalled).toBe(false);
    });

    test("detects zero progress stall", async () => {
      const detector = new StallDetector({
        modelTimeoutMs: 500,
        toolTimeoutMs: 500,
        zeroProgressTimeoutMs: 50
      });

      expect(detector.checkStall().stalled).toBe(false);
      await new Promise((r) => setTimeout(r, 60));

      const stall = detector.checkStall();
      expect(stall.stalled).toBe(true);
      expect(stall.reason).toBe("no_progress");
      expect(stall.message).toContain("stalled with zero progress");

      detector.recordProgress("Made some progress");
      expect(detector.checkStall().stalled).toBe(false);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. TaskStore Unit Tests
  // ─────────────────────────────────────────────────────────────
  describe("TaskStore (Spec §23, §25)", () => {
    test("persists, retrieves, lists, and deletes tasks", () => {
      const store = new TaskStore(tempDir);
      const runId = "test_run_123";

      const record: TaskRecord = {
        runId,
        state: "RUNNING",
        task: "Build calculator",
        cwd: tempDir,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        currentIteration: 1,
        budgets: { maxIterations: 10 },
        consumption: {
          iterations: 1,
          toolCalls: 0,
          tokens: 50,
          filesChanged: 0,
          executionTimeMs: 100
        },
        conversationHistory: [],
        filesChanged: []
      };

      store.saveTask(record);

      const retrieved = store.getTask(runId);
      expect(retrieved).not.toBeNull();
      expect(retrieved?.runId).toBe(runId);
      expect(retrieved?.state).toBe("RUNNING");
      expect(retrieved?.task).toBe("Build calculator");

      const list = store.listTasks();
      expect(list.length).toBe(1);
      expect(list[0].runId).toBe(runId);

      const deleted = store.deleteTask(runId);
      expect(deleted).toBe(true);
      expect(store.getTask(runId)).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Integration Test: Pause and Resume (Spec Test 5)
  // ─────────────────────────────────────────────────────────────
  describe("Spec Integration Test 5: Task Pause and Resume Lifecycle", () => {
    test("pauses multi-step task at turn boundary, saves state, and resumes to completion", async () => {
      const runner = new TaskRunner({ workspaceDir: tempDir });
      const runId = "spec_test_5_run";

      let turnCount = 0;
      let resumeTurnReached = false;

      // Track state transitions
      const stateTransitions: TaskState[] = [];
      const runnerWithEvents = new TaskRunner({
        workspaceDir: tempDir,
        events: {
          onStateChange: (state) => stateTransitions.push(state)
        }
      });

      // Mock multi-step agent: Step 1 writes step1.txt, Step 2 writes step2.txt and completes
      const mockClient: ChatModelClient = {
        chat: async () => ({ role: "assistant", content: "" }),
        chatStream: async (messages: Message[]) => {
          turnCount++;
          if (turnCount === 1) {
            // Signal pause during turn 1 so agent completes step 1 and halts at turn boundary
            runnerWithEvents.pauseTask(runId);

            return {
              role: "assistant",
              content: "Creating step1 file",
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: {
                    name: "write_file",
                    arguments: {
                      path: path.join(tempDir, "step1.txt"),
                      content: "Step 1 complete"
                    }
                  }
                }
              ]
            };
          } else if (turnCount === 2) {
            // After pause and resume, agent receives resume context and completes task
            resumeTurnReached = true;
            return {
              role: "assistant",
              content: "Creating step2 file",
              tool_calls: [
                {
                  id: "call_2",
                  type: "function",
                  function: {
                    name: "write_file",
                    arguments: {
                      path: path.join(tempDir, "step2.txt"),
                      content: "Step 2 complete"
                    }
                  }
                }
              ]
            };
          } else {
            return {
              role: "assistant",
              content: "All steps finished."
            };
          }
        }
      };

      const agent1 = new Agent({
        client: mockClient,
        cwd: tempDir,
        headless: true,
        autoConfirm: true
      });

      // Start task
      const startPromise = runnerWithEvents.startTask({
        runId,
        agent: agent1,
        task: "Execute two-step migration"
      });

      const pausedRecord = await startPromise;

      // Verify task halted safely in PAUSED state
      expect(pausedRecord.state).toBe("PAUSED");
      expect(fs.existsSync(path.join(tempDir, "step1.txt"))).toBe(true);
      expect(fs.existsSync(path.join(tempDir, "step2.txt"))).toBe(false);

      // Verify disk persistence
      const persistedRecord = runnerWithEvents.getTaskStatus(runId);
      expect(persistedRecord).not.toBeNull();
      expect(persistedRecord?.state).toBe("PAUSED");
      expect(persistedRecord?.filesChanged).toContain("step1.txt");
      expect(persistedRecord?.conversationHistory.length).toBeGreaterThan(0);

      // Now create a fresh Agent instance (simulating new process / session) and resume
      const agent2 = new Agent({
        client: mockClient,
        cwd: tempDir,
        headless: true,
        autoConfirm: true
      });

      const completedRecord = await runnerWithEvents.resumeTask(runId, {
        agent: agent2
      });

      expect(completedRecord.state).toBe("COMPLETED");
      expect(resumeTurnReached).toBe(true);
      expect(fs.existsSync(path.join(tempDir, "step2.txt"))).toBe(true);
      expect(completedRecord.filesChanged).toContain("step2.txt");

      // Verify final persisted record is COMPLETED
      const finalRecord = runnerWithEvents.getTaskStatus(runId);
      expect(finalRecord?.state).toBe("COMPLETED");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Integration Test: Budget Limit Halt (Spec Test 8)
  // ─────────────────────────────────────────────────────────────
  describe("Spec Integration Test 8: Budget Limit Enforced Halt & Resume", () => {
    test("halts execution when iteration budget is exhausted, allows extending budget and resuming", async () => {
      const runner = new TaskRunner({ workspaceDir: tempDir });
      const runId = "spec_test_8_run";

      let iterationCount = 0;

      // An agent that runs forever in a loop unless halted by budget
      const mockClient: ChatModelClient = {
        chat: async () => ({ role: "assistant", content: "" }),
        chatStream: async () => {
          iterationCount++;
          if (iterationCount < 4) {
            return {
              role: "assistant",
              content: `Iteration ${iterationCount} working...`,
              tool_calls: [
                {
                  id: `call_${iterationCount}`,
                  type: "function",
                  function: {
                    name: "read_file",
                    arguments: { filePath: "dummy.txt" }
                  }
                }
              ]
            };
          }
          return {
            role: "assistant",
            content: "Task goal finally achieved."
          };
        }
      };

      fs.writeFileSync(path.join(tempDir, "dummy.txt"), "hello");

      const agent = new Agent({
        client: mockClient,
        cwd: tempDir,
        headless: true,
        autoConfirm: true
      });

      // 1. Run with restrictive budget of maxIterations: 2
      const record = await runner.startTask({
        runId,
        agent,
        task: "Complex multi-step task",
        budgets: { maxIterations: 2 }
      });

      // Verify task halted in PAUSED state due to budget
      expect(record.state).toBe("PAUSED");
      expect(record.stopReason).toContain("Maximum iteration limit reached");
      expect(record.consumption.iterations).toBe(3);

      // Verify state saved to disk
      const stored = runner.getTaskStatus(runId);
      expect(stored?.state).toBe("PAUSED");
      expect(stored?.consumption.iterations).toBe(3);

      // 2. Extend budget and resume task to completion
      const agentResume = new Agent({
        client: mockClient,
        cwd: tempDir,
        headless: true,
        autoConfirm: true
      });

      const resumedRecord = await runner.resumeTask(runId, {
        agent: agentResume,
        additionalBudgets: { maxIterations: 6 }
      });

      expect(resumedRecord.state).toBe("COMPLETED");
      expect(resumedRecord.consumption.iterations).toBeGreaterThanOrEqual(4);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 6. Task Cancellation Lifecycle Test
  // ─────────────────────────────────────────────────────────────
  describe("Task Cancellation", () => {
    test("cancelling a task transitions state to CANCELLED and halts agent", async () => {
      const runner = new TaskRunner({ workspaceDir: tempDir });
      const runId = "test_cancel_run";

      const mockClient: ChatModelClient = {
        chat: async () => ({ role: "assistant", content: "" }),
        chatStream: async () => {
          return {
            role: "assistant",
            content: "Working...",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "read_file",
                  arguments: { filePath: "dummy.txt" }
                }
              }
            ]
          };
        }
      };

      fs.writeFileSync(path.join(tempDir, "dummy.txt"), "data");

      const agent = new Agent({
        client: mockClient,
        cwd: tempDir,
        headless: true,
        autoConfirm: true
      });

      const taskPromise = runner.startTask({
        runId,
        agent,
        task: "Never ending task"
      });

      // Immediately cancel
      runner.cancelTask(runId);

      const record = await taskPromise;
      expect(record.state).toBe("CANCELLED");
      expect(record.stopReason).toContain("Cancelled");

      const saved = runner.getTaskStatus(runId);
      expect(saved?.state).toBe("CANCELLED");
    });
  });
});
