/**
 * Task State Store
 * Persists and retrieves serialized task execution state to disk so tasks
 * survive process interruption, can be paused, and resumed without starting from zero.
 * Specification Reference: Section 23 and Section 25.
 */

import * as fs from "fs";
import * as path from "path";
import { TaskRecord } from "./types";

export class TaskStore {
  private storageDir: string;

  constructor(baseDir: string = process.cwd()) {
    this.storageDir = path.resolve(baseDir, ".harness", "tasks");
    if (!fs.existsSync(this.storageDir)) {
      fs.mkdirSync(this.storageDir, { recursive: true });
    }
  }

  public getStorageDir(): string {
    return this.storageDir;
  }

  private getTaskFilePath(runId: string): string {
    // Sanitize filename
    const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.storageDir, `${safeId}.json`);
  }

  public static readonly SCHEMA_VERSION = 1;

  /**
   * Save or update a task record atomically to disk.
   */
  public saveTask(record: TaskRecord): void {
    const filePath = this.getTaskFilePath(record.runId);
    const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    const normalized: TaskRecord = {
      schemaVersion: record.schemaVersion ?? TaskStore.SCHEMA_VERSION,
      ...record
    };
    const payload = JSON.stringify(normalized, null, 2);

    fs.writeFileSync(tempPath, payload, "utf-8");
    fs.renameSync(tempPath, filePath);
  }

  private validateTaskRecord(parsed: any): TaskRecord | null {
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.runId !== "string" || typeof parsed.state !== "string") return null;
    if (typeof parsed.task !== "string" || typeof parsed.cwd !== "string") return null;
    if (parsed.schemaVersion !== undefined && typeof parsed.schemaVersion !== "number") return null;
    return parsed as TaskRecord;
  }

  /**
   * Retrieve a task record by its run ID.
   */
  public getTask(runId: string): TaskRecord | null {
    const filePath = this.getTaskFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return null;
    }

    try {
      const contents = fs.readFileSync(filePath, "utf-8");
      return this.validateTaskRecord(JSON.parse(contents));
    } catch {
      return null;
    }
  }

  /**
   * Detects tasks left in active states (RUNNING/RECOVERING/WAITING) after a crash,
   * transitions them safely to PAUSED, and marks any in-flight tool calls as interrupted.
   */
  public recoverInterruptedTasks(): TaskRecord[] {
    const recovered: TaskRecord[] = [];
    const activeStates = new Set(["RUNNING", "RECOVERING", "WAITING"]);

    for (const record of this.listTasks()) {
      if (!activeStates.has(record.state)) continue;

      if (record.inFlightToolCalls) {
        record.inFlightToolCalls = record.inFlightToolCalls.map((tc) =>
          tc.status === "started"
            ? { ...tc, status: "interrupted", completedAt: new Date().toISOString() }
            : tc
        );
      }

      record.state = "PAUSED";
      record.updatedAt = new Date().toISOString();
      record.stopReason = "Interrupted by unexpected process exit (safe resume required)";
      this.saveTask(record);
      recovered.push(record);
    }

    return recovered;
  }

  /**
   * List all stored tasks sorted by most recent update.
   */
  public listTasks(): TaskRecord[] {
    if (!fs.existsSync(this.storageDir)) {
      return [];
    }

    const files = fs.readdirSync(this.storageDir);
    const records: TaskRecord[] = [];

    for (const file of files) {
      if (file.endsWith(".json")) {
        try {
          const contents = fs.readFileSync(path.join(this.storageDir, file), "utf-8");
          const record = JSON.parse(contents) as TaskRecord;
          if (record && record.runId) {
            records.push(record);
          }
        } catch {
          // Ignore corrupted files
        }
      }
    }

    return records.sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }

  /**
   * Delete a task record.
   */
  public deleteTask(runId: string): boolean {
    const filePath = this.getTaskFilePath(runId);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}
