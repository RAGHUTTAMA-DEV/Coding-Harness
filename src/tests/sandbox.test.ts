import { expect, test, describe, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { LocalExecutionBackend } from "../sandbox";

describe("LocalExecutionBackend sandbox", () => {
  const backend = new LocalExecutionBackend();
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Ignore transient Windows directory lock after process termination
      }
    }
  });

  test("strips non-allowlisted secret env vars from child processes", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "AIzaSySecretKeyThatMustNotLeak1234567890";

    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-sandbox-env-"));
      tempDirs.push(dir);

      const res = await backend.execute({
        command: `bun -e "console.log('KEY=' + (process.env.GEMINI_API_KEY || 'MISSING'))"`,
        cwd: dir
      });

      expect(res.exitCode).toBe(0);
      expect(res.output).toContain("KEY=MISSING");
      expect(res.output).not.toContain("AIzaSySecretKeyThatMustNotLeak");
    } finally {
      if (prevKey === undefined) {
        delete process.env.GEMINI_API_KEY;
      } else {
        process.env.GEMINI_API_KEY = prevKey;
      }
    }
  });

  test("redacts secrets printed to stdout/stderr", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-sandbox-redact-"));
    tempDirs.push(dir);

    const res = await backend.execute({
      command: `bun -e "console.log('token: sk-abcdefghijklmnopqrstuvwx123456')"`,
      cwd: dir
    });

    expect(res.output).toContain("[REDACTED:OpenAI API Key]");
    expect(res.output).not.toContain("sk-abcdefghijklmnopqrstuvwx123456");
  });

  test("terminates process tree on AbortSignal", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-sandbox-kill-"));
    tempDirs.push(dir);

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);

    const startedAt = Date.now();
    const res = await backend.execute({
      command: `bun -e "setTimeout(() => console.log('SHOULD_NOT_FINISH'), 10000)"`,
      cwd: dir,
      timeoutMs: 10_000,
      signal: controller.signal
    });

    const elapsed = Date.now() - startedAt;
    expect(res.aborted).toBe(true);
    expect(res.output).not.toContain("SHOULD_NOT_FINISH");
    expect(elapsed).toBeLessThan(5000);
  });
});
