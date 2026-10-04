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

  /**
   * Save or update a task record atomically to disk.
   */
  public saveTask(record: TaskRecord): void {
    const filePath = this.getTaskFilePath(record.runId);
    const tempPath = `${filePath}.tmp.${Date.now()}`;
    const payload = JSON.stringify(record, null, 2);

    fs.writeFileSync(tempPath, payload, "utf-8");
    fs.renameSync(tempPath, filePath);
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
      return JSON.parse(contents) as TaskRecord;
    } catch {
      return null;
    }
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
