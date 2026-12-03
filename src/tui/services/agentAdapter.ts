import { Agent } from "../../agent";
import { ChatModelClient, Message } from "../../client";
import { ApprovalRequest } from "../../guardrails/types";
import { SessionStore } from "../../session/sessionStore";
import { RuntimeEventAdapter } from "../events/runtimeEventAdapter";
import { RuntimeUiEvent } from "../events/uiEvents";

export class AgentAdapter {
  private runCounter = 0;
  private currentRunId: string | null = null;
  private eventAdapter: RuntimeEventAdapter;

  constructor(
    private readonly agent: Agent,
    private readonly emit: (event: RuntimeUiEvent) => void
  ) {
    this.eventAdapter = new RuntimeEventAdapter(emit);
  }

  public isRunning(): boolean {
    return this.agent.isRunning;
  }

  public setApprovalHandler(handler?: (request: ApprovalRequest) => Promise<boolean>): void {
    this.agent.setApprovalHandler(handler);
  }

  public setClient(client: ChatModelClient): void {
    this.agent.setClient(client);
  }

  public getHistory(): Message[] {
    return this.agent.getHistory();
  }

  public setHistory(messages: Message[]): void {
    this.agent.setHistory(messages);
  }

  public clearHistory(): void {
    this.agent.clearHistory();
  }

  public getTotalTokens(): number {
    return this.agent.getTotalTokens();
  }

  public getTokenThreshold(): number {
    return this.agent.getTokenThreshold();
  }

  public getToolExecutionMode(): "sequential" | "parallel" {
    return this.agent.getToolExecutionMode();
  }

  public setToolExecutionMode(mode: "sequential" | "parallel"): void {
    this.agent.setToolExecutionMode(mode);
  }

  public interrupt(): void {
    if (!this.agent.isRunning) return;
    this.agent.isInterrupted = true;
    if (this.currentRunId) {
      this.emit({ type: "run.interrupted", runId: this.currentRunId });
    }
  }

  public async runPrompt(prompt: string, sessionId: string): Promise<string> {
    if (this.agent.isRunning) {
      throw new Error("Agent is already running.");
    }

    const runId = `run_${Date.now()}_${++this.runCounter}`;
    this.currentRunId = runId;
    this.emit({ type: "run.started", runId, sessionId });

    try {
      const events = this.eventAdapter.createAgentEvents(runId);
      const result = await this.agent.run(prompt, events);

      try {
        await SessionStore.saveSession(sessionId, this.agent.getHistory());
      } catch {
        // Session persistence failure should not crash the active UI
      }

      this.emit({
        type: "run.completed",
        runId,
        totalTokens: this.agent.getTotalTokens(),
        tokenThreshold: this.agent.getTokenThreshold()
      });

      return result;
    } catch (err: any) {
      this.emit({
        type: "run.failed",
        runId,
        message: err?.message || String(err)
      });
      throw err;
    } finally {
      this.currentRunId = null;
    }
  }
}
