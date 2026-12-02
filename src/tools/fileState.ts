import * as fs from "fs/promises";
import * as path from "path";
import * as crypto from "crypto";
import { ToolExecutionContext } from "./types";

export function normalizeTrackedPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function computeContentHash(content: Buffer | string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function recordFileRead(
  context: ToolExecutionContext | undefined,
  targetPath: string,
  stats: { mtimeMs?: number; size?: number },
  contentHash?: string
): void {
  if (!context?.readFiles) return;
  const key = normalizeTrackedPath(targetPath);
  context.readFiles.set(key, {
    path: path.resolve(targetPath),
    readAt: Date.now(),
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    contentHash
  });
}

export function invalidateFileRead(
  readFiles: Map<string, any> | undefined,
  targetPath: string
): void {
  if (!readFiles) return;
  readFiles.delete(normalizeTrackedPath(targetPath));
}

export async function verifyFileEditable(
  context: ToolExecutionContext | undefined,
  targetPath: string,
  displayPath: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!context?.readFiles) {
    return { ok: true };
  }

  let fileExists = false;
  try {
    const st = await fs.stat(targetPath);
    fileExists = st.isFile();
  } catch {
    fileExists = false;
  }

  if (!fileExists) {
    return { ok: true };
  }

  const key = normalizeTrackedPath(targetPath);
  const recorded = context.readFiles.get(key);
  if (!recorded) {
    return {
      ok: false,
      error: `Error: File '${displayPath}' has not been read yet in this run. Run 'read_file' before editing or overwriting it.`
    };
  }

  if (recorded.contentHash) {
    const currentBuffer = await fs.readFile(targetPath);
    const currentHash = computeContentHash(currentBuffer);
    if (currentHash !== recorded.contentHash) {
      return {
        ok: false,
        error: `Error: Stale read detected for '${displayPath}'. The file changed on disk since it was last read. Run 'read_file' again before editing.`
      };
    }
  }

  return { ok: true };
}

export async function atomicWriteFile(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `.${base}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  await fs.writeFile(tmpPath, content, "utf-8");
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}
