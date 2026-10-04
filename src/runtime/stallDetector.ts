/**
 * Stall Detector
 * Monitors runtime activity heartbeats and detects timeouts, inactive stalls,
 * and zero-progress execution loops.
 * Specification Reference: Section 26.
 */

import { StallStatus, StallTimeouts } from "./types";

export class StallDetector {
  private timeouts: Required<StallTimeouts>;

  private lastModelRequestTime: number = 0;
  private lastModelResponseTime: number = 0;
  private lastToolStartTime: number = 0;
  private lastToolEndTime: number = 0;
  private lastStateChangeTime: number = 0;

  private activeToolName?: string;
  private isWaitingOnModel: boolean = false;
  private isExecutingTool: boolean = false;

  constructor(timeouts: StallTimeouts = {}) {
    this.timeouts = {
      modelTimeoutMs: timeouts.modelTimeoutMs ?? 90000,
      toolTimeoutMs: timeouts.toolTimeoutMs ?? 60000,
      noProgressTimeoutMs: timeouts.noProgressTimeoutMs ?? timeouts.zeroProgressTimeoutMs ?? 180000
    };

    const now = Date.now();
    this.lastStateChangeTime = now;
    this.lastModelResponseTime = now;
    this.lastToolEndTime = now;
  }

  public recordModelRequest(): void {
    this.lastModelRequestTime = Date.now();
    this.isWaitingOnModel = true;
  }

  public recordModelResponse(): void {
    const now = Date.now();
    this.lastModelResponseTime = now;
    this.isWaitingOnModel = false;
    this.lastStateChangeTime = now;
  }

  public recordToolStart(toolName: string): void {
    this.activeToolName = toolName;
    this.lastToolStartTime = Date.now();
    this.isExecutingTool = true;
  }

  public recordToolEnd(): void {
    const now = Date.now();
    this.lastToolEndTime = now;
    this.isExecutingTool = false;
    this.activeToolName = undefined;
    this.lastStateChangeTime = now;
  }

  public recordStateChange(): void {
    this.lastStateChangeTime = Date.now();
  }

  public recordProgress(message?: string): void {
    this.lastStateChangeTime = Date.now();
  }

  /**
   * Inspect current timestamps against timeout limits.
   */
  public checkStall(): StallStatus {
    const now = Date.now();

    // 1. Check Model Response Timeout
    if (this.isWaitingOnModel && this.lastModelRequestTime > 0) {
      const elapsed = now - this.lastModelRequestTime;
      if (elapsed >= this.timeouts.modelTimeoutMs) {
        return {
          stalled: true,
          reason: "model_timeout",
          elapsedSinceActivityMs: elapsed,
          message: `Model response timed out after ${Math.floor(elapsed / 1000)}s (limit: ${Math.floor(this.timeouts.modelTimeoutMs / 1000)}s)`
        };
      }
    }

    // 2. Check Tool Execution Timeout
    if (this.isExecutingTool && this.lastToolStartTime > 0) {
      const elapsed = now - this.lastToolStartTime;
      if (elapsed >= this.timeouts.toolTimeoutMs) {
        return {
          stalled: true,
          reason: "tool_timeout",
          elapsedSinceActivityMs: elapsed,
          message: `Tool '${this.activeToolName || "unknown"}' execution timed out after ${Math.floor(elapsed / 1000)}s (limit: ${Math.floor(this.timeouts.toolTimeoutMs / 1000)}s)`
        };
      }
    }

    // 3. Check Overall No-Progress Stall
    const lastActivity = Math.max(
      this.lastStateChangeTime,
      this.lastModelResponseTime,
      this.lastToolEndTime
    );
    const elapsedNoProgress = now - lastActivity;
    if (elapsedNoProgress >= this.timeouts.noProgressTimeoutMs) {
      return {
        stalled: true,
        reason: "no_progress",
        elapsedSinceActivityMs: elapsedNoProgress,
        message: `Task execution stalled with zero progress for ${Math.floor(elapsedNoProgress / 1000)}s (limit: ${Math.floor(this.timeouts.noProgressTimeoutMs / 1000)}s)`
      };
    }

    return {
      stalled: false,
      reason: "none",
      elapsedSinceActivityMs: elapsedNoProgress
    };
  }

  public reset(): void {
    const now = Date.now();
    this.lastModelRequestTime = 0;
    this.lastModelResponseTime = now;
    this.lastToolStartTime = 0;
    this.lastToolEndTime = now;
    this.lastStateChangeTime = now;
    this.isWaitingOnModel = false;
    this.isExecutingTool = false;
    this.activeToolName = undefined;
  }
}
