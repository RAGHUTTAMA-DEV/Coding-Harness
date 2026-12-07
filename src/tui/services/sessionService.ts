import * as fs from "fs";
import * as path from "path";
import { Message } from "../../client";
import {
  SessionEntry,
  SessionHeader,
  SessionStore,
  buildSessionPath,
  loadEntriesFromFile,
  sessionEntryToContextMessages
} from "../../session/sessionStore";

export interface SessionSummary {
  id: string;
  shortId: string;
  title: string;
  cwd: string;
  lastActivity: Date;
  messageCount: number;
  hasBranches: boolean;
  corrupted: boolean;
  error?: string;
}

export type SessionLoadResult =
  | {
      ok: true;
      sessionId: string;
      messages: Message[];
      isEmpty: boolean;
      hasBranches: boolean;
      header: SessionHeader;
    }
  | {
      ok: false;
      sessionId: string;
      error: string;
    };

function detectBranches(entries: SessionEntry[]): boolean {
  const childCounts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.parentId) {
      const count = (childCounts.get(entry.parentId) || 0) + 1;
      if (count > 1) return true;
      childCounts.set(entry.parentId, count);
    }
  }
  return false;
}

function extractTitle(entries: SessionEntry[], fallbackId: string): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === "session_info" && e.title?.trim()) {
      return e.title.trim();
    }
  }
  for (const e of entries) {
    if (e.type === "message" && e.message.role === "user" && e.message.content?.trim()) {
      const firstLine = e.message.content.trim().split(/\r?\n/)[0];
      return firstLine.length > 48 ? firstLine.slice(0, 45) + "..." : firstLine;
    }
  }
  return fallbackId;
}

function resolveSessionFilePath(dir: string, sessionId: string): string | null {
  const jsonlPath = path.join(dir, `${sessionId}.jsonl`);
  if (fs.existsSync(jsonlPath)) return jsonlPath;
  const jsonPath = path.join(dir, `${sessionId}.json`);
  if (fs.existsSync(jsonPath)) return jsonPath;
  return null;
}

export class SessionService {
  public async listSessions(scope: "current" | "all" = "current"): Promise<SessionSummary[]> {
    if (scope === "current") {
      const dir = SessionStore.getSessionsDir();
      const raw = await SessionStore.listSessions();
      return await this.enrichSessionList(dir, raw);
    }

    const currentDir = SessionStore.getSessionsDir();
    const rootSessionsDir = path.dirname(currentDir);
    const summaries: SessionSummary[] = [];

    try {
      const projectDirs = await fs.promises.readdir(rootSessionsDir, { withFileTypes: true });
      for (const dirent of projectDirs) {
        if (!dirent.isDirectory()) continue;
        const projDir = path.join(rootSessionsDir, dirent.name);
        const files = await fs.promises.readdir(projDir);
        const items: Array<{ id: string; date: Date }> = [];
        for (const file of files) {
          if (file.endsWith(".jsonl") || file.endsWith(".json")) {
            const id = file.endsWith(".jsonl")
              ? path.basename(file, ".jsonl")
              : path.basename(file, ".json");
            const stats = await fs.promises.stat(path.join(projDir, file));
            items.push({ id, date: stats.mtime });
          }
        }
        const enriched = await this.enrichSessionList(projDir, items);
        summaries.push(...enriched);
      }
    } catch {
      return await this.listSessions("current");
    }

    return summaries.sort((a, b) => b.lastActivity.getTime() - a.lastActivity.getTime());
  }

  private async enrichSessionList(
    dir: string,
    raw: Array<{ id: string; date: Date }>
  ): Promise<SessionSummary[]> {
    const results: SessionSummary[] = [];
    for (const item of raw) {
      const filePath = resolveSessionFilePath(dir, item.id);
      const shortId = item.id.length > 12 ? item.id.slice(-10) : item.id;
      if (!filePath) continue;

      try {
        const { header, entries } = loadEntriesFromFile(filePath);
        const pathEntries = buildSessionPath(entries);
        const messageCount = pathEntries.filter((e) => e.type === "message").length;
        results.push({
          id: item.id,
          shortId,
          title: extractTitle(entries, item.id),
          cwd: header.cwd || process.cwd(),
          lastActivity: item.date,
          messageCount,
          hasBranches: detectBranches(entries),
          corrupted: false
        });
      } catch (err: any) {
        results.push({
          id: item.id,
          shortId,
          title: item.id,
          cwd: process.cwd(),
          lastActivity: item.date,
          messageCount: 0,
          hasBranches: false,
          corrupted: true,
          error: err?.message || "Malformed session file"
        });
      }
    }
    return results;
  }

  public async loadSession(sessionId: string): Promise<SessionLoadResult> {
    const dir = SessionStore.getSessionsDir();
    const targetPath = resolveSessionFilePath(dir, sessionId);
    if (!targetPath) {
      return {
        ok: false,
        sessionId,
        error: `Session "${sessionId}" not found.`
      };
    }

    try {
      const { header, entries } = loadEntriesFromFile(targetPath);
      const pathEntries = buildSessionPath(entries);
      const messages = pathEntries.flatMap(sessionEntryToContextMessages);
      return {
        ok: true,
        sessionId,
        messages,
        isEmpty: messages.length === 0,
        hasBranches: detectBranches(entries),
        header
      };
    } catch (err: any) {
      return {
        ok: false,
        sessionId,
        error: err?.message || `Failed to parse session "${sessionId}".`
      };
    }
  }

  public async saveSession(sessionId: string, messages: Message[]): Promise<void> {
    await SessionStore.saveSession(sessionId, messages);
  }

  public async deleteSession(sessionId: string): Promise<void> {
    await SessionStore.deleteSession(sessionId);
  }
}
