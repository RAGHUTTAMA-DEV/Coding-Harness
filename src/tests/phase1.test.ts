import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import * as os from "os";
import { execFileSync } from "child_process";
import { readTool } from "../tools/read";
import { writeTool } from "../tools/write";
import { editTool } from "../tools/edit";
import { bashTool } from "../tools/bash";
import { jobStatusTool, jobOutputTool, jobKillTool } from "../tools/jobs";
import { gitStatusTool, gitDiffTool, gitRollbackTool, getDirtyGitPaths } from "../tools/git";
import { FileReadState, ToolExecutionContext } from "../tools/types";
import { BackgroundJobManager } from "../runtime/backgroundJobs";
import { PolicyEngine } from "../guardrails/policyEngine";
import { computeDiff, computeDiffStats } from "../utils/diff";

function makeContext(cwd: string, overrides?: Partial<ToolExecutionContext>): ToolExecutionContext {
  return {
    runId: "test-run-1",
    cwd,
    client: {} as any,
    agentId: "agent-1",
    delegationDepth: 0,
    maxDelegationDepth: 2,
    readFiles: new Map<string, FileReadState>(),
    changedFiles: new Set<string>(),
    backgroundJobManager: new BackgroundJobManager(),
    ...overrides
  };
}

describe("Phase 1: Core Developer Experience", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "harness-phase1-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  describe("1. Read-before-edit & stale-file detection", () => {
    test("enforces read_file before edit_file and write_file overwrite, while allowing new file creation", async () => {
      const ctx = makeContext(tempDir);

      // Creating a brand new file is allowed without prior read_file
      const createRes = await writeTool.run({ path: "new.txt", content: "hello\nworld\n" }, ctx);
      expect(createRes).toContain("Success");

      // Create an existing file externally (not yet read by agent)
      const existingPath = path.join(tempDir, "existing.txt");
      await fs.writeFile(existingPath, "alpha\nbeta\ngamma\n", "utf-8");

      const editUnread = await editTool.run(
        { path: "existing.txt", search: "beta", replace: "BETA" },
        ctx
      );
      expect(editUnread).toContain("Error:");
      expect(editUnread).toContain("read_file");

      const writeUnread = await writeTool.run(
        { path: "existing.txt", content: "overwritten" },
        ctx
      );
      expect(writeUnread).toContain("Error:");
      expect(writeUnread).toContain("read_file");

      // Read it, then edit succeeds
      const readRes = await readTool.run({ path: "existing.txt" }, ctx);
      expect(readRes).toContain("2: beta");

      const editOk = await editTool.run(
        { path: "existing.txt", search: "beta", replace: "BETA" },
        ctx
      );
      expect(editOk).toContain("Success");

      // Second consecutive edit also succeeds because readFiles hash was refreshed
      const editOk2 = await editTool.run(
        { path: "existing.txt", search: "gamma", replace: "GAMMA" },
        ctx
      );
      expect(editOk2).toContain("Success");
      expect(await fs.readFile(existingPath, "utf-8")).toBe("alpha\nBETA\nGAMMA\n");
    });

    test("detects external file modification (stale read) and aborts edit", async () => {
      const ctx = makeContext(tempDir);
      const filePath = path.join(tempDir, "stale.txt");
      await fs.writeFile(filePath, "one\ntwo\nthree\n", "utf-8");

      await readTool.run({ path: "stale.txt" }, ctx);

      // Simulate external process modifying file
      await fs.writeFile(filePath, "one\ntwo-external\nthree\n", "utf-8");

      const staleRes = await editTool.run(
        { path: "stale.txt", search: "three", replace: "THREE" },
        ctx
      );
      expect(staleRes).toContain("Stale read detected");
      expect(await fs.readFile(filePath, "utf-8")).toBe("one\ntwo-external\nthree\n");

      // Re-reading refreshes hash and allows edit
      await readTool.run({ path: "stale.txt" }, ctx);
      const retryRes = await editTool.run(
        { path: "stale.txt", search: "three", replace: "THREE" },
        ctx
      );
      expect(retryRes).toContain("Success");
    });
  });

  describe("2. Multi-edit & replace_all", () => {
    test("replace_all replaces all occurrences and reports count", async () => {
      const ctx = makeContext(tempDir);
      const filePath = path.join(tempDir, "multi.ts");
      await fs.writeFile(filePath, "const foo = 1;\nconst bar = foo + foo;\n", "utf-8");
      await readTool.run({ path: "multi.ts" }, ctx);

      const res = await editTool.run(
        { path: "multi.ts", search: "foo", replace: "baz", replace_all: true },
        ctx
      );
      expect(res).toContain("Success");
      expect(res).toContain("3 exact occurrences replaced");
      expect(await fs.readFile(filePath, "utf-8")).toBe("const baz = 1;\nconst bar = baz + baz;\n");
    });

    test("edits array applies multiple hunks atomically and rolls back if any hunk fails", async () => {
      const ctx = makeContext(tempDir);
      const filePath = path.join(tempDir, "hunks.ts");
      const original = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
      await fs.writeFile(filePath, original, "utf-8");
      await readTool.run({ path: "hunks.ts" }, ctx);

      // Failing second hunk should not write hunk 1
      const failRes = await editTool.run(
        {
          path: "hunks.ts",
          edits: [
            { search: "const a = 1;", replace: "const a = 10;" },
            { search: "const missing = 99;", replace: "const missing = 0;" }
          ]
        },
        ctx
      );
      expect(failRes).toContain("Error in edit #2");
      expect(await fs.readFile(filePath, "utf-8")).toBe(original);

      // Valid multi-hunk edit succeeds
      const okRes = await editTool.run(
        {
          path: "hunks.ts",
          edits: [
            { search: "const a = 1;", replace: "const a = 10;" },
            { search: "const c = 3;", replace: "const c = 30;" }
          ]
        },
        ctx
      );
      expect(okRes).toContain("Success: Applied 2 edit(s) atomically");
      expect(await fs.readFile(filePath, "utf-8")).toBe("const a = 10;\nconst b = 2;\nconst c = 30;\n");
    });
  });

  describe("3. Interactive diff preview & session approval", () => {
    test("computeDiffStats counts added, removed, and unchanged lines", () => {
      const hunks = computeDiff("a\nb\nc", "a\nx\ny\nc");
      const stats = computeDiffStats(hunks);
      expect(stats.added).toBe(2);
      expect(stats.removed).toBe(1);
      expect(stats.unchanged).toBe(2);
    });

    test("PolicyEngine supports approve-for-session [s] and records user_session", async () => {
      const engine = new PolicyEngine(undefined, "workspace-write");
      const mockRl = {
        question: (_prompt: string, cb: (answer: string) => void) => cb("s")
      } as any;

      // npm install triggers ASK (MEDIUM risk) in CommandPolicy
      const firstApproved = await engine.checkPermission(
        "run_command",
        { command: "npm install lodash" },
        { workspaceDir: tempDir, profile: "workspace-write", headless: false },
        mockRl
      );
      expect(firstApproved).toBe(true);
      expect(engine.isSessionApproved("run_command")).toBe(true);

      // Second ASK call for run_command should auto-approve via session without prompting
      let promptedAgain = false;
      const failIfPromptedRl = {
        question: (_prompt: string, cb: (answer: string) => void) => {
          promptedAgain = true;
          cb("n");
        }
      } as any;

      const secondApproved = await engine.checkPermission(
        "run_command",
        { command: "npm install zod" },
        { workspaceDir: tempDir, profile: "workspace-write", headless: false },
        failIfPromptedRl
      );
      expect(secondApproved).toBe(true);
      expect(promptedAgain).toBe(false);
      expect(engine.getApprovalHistory().at(-1)?.source).toBe("user_session");
    });
  });

  describe("4. Background shell jobs", () => {
    test("starts background job, polls status, paginates output, and kills process tree", async () => {
      const ctx = makeContext(tempDir);

      // Start short background job that prints output and exits
      const startRaw = await bashTool.run(
        {
          command: `bun -e "console.log('line1'); console.log('line2');"`,
          background: true
        },
        ctx
      );
      const started = JSON.parse(startRaw);
      expect(started.status).toBe("started");
      expect(started.jobId).toMatch(/^job_/);

      // Wait briefly for completion
      let statusObj: any;
      for (let i = 0; i < 30; i++) {
        statusObj = JSON.parse(await jobStatusTool.run({ jobId: started.jobId }, ctx));
        if (statusObj.state !== "running") break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(statusObj.state).toBe("completed");
      expect(statusObj.exitCode).toBe(0);

      // Paginate output
      const page1 = JSON.parse(
        await jobOutputTool.run({ jobId: started.jobId, offset: 0, limit: 5 }, ctx)
      );
      expect(page1.text ?? page1.output).toBe("line1");
      expect(page1.hasMore).toBe(true);

      const page2 = JSON.parse(
        await jobOutputTool.run({ jobId: started.jobId, offset: page1.nextOffset, limit: 20 }, ctx)
      );
      expect(page2.output).toContain("line2");

      // Start long-running job and kill it
      const longRaw = await bashTool.run(
        {
          command: `bun -e "setInterval(() => {}, 1000)"`,
          background: true
        },
        ctx
      );
      const longJob = JSON.parse(longRaw);
      const killRes = JSON.parse(await jobKillTool.run({ jobId: longJob.jobId }, ctx));
      expect(killRes.ok).toBe(true);
      expect(killRes.status.state).toBe("cancelled");
    });
  });

  describe("5. Git status, diff, and agent-safe rollback", () => {
    test("inspects git status/diff and rolls back only agent-owned changes while preserving user work", async () => {
      execFileSync("git", ["init"], { cwd: tempDir, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tempDir, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test User"], { cwd: tempDir, stdio: "ignore" });

      await fs.writeFile(path.join(tempDir, "tracked.txt"), "base1\n", "utf-8");
      await fs.writeFile(path.join(tempDir, "user_dirty.txt"), "user-base\n", "utf-8");
      execFileSync("git", ["add", "."], { cwd: tempDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "initial"], { cwd: tempDir, stdio: "ignore" });

      // Simulate pre-existing user modification before agent run
      await fs.writeFile(path.join(tempDir, "user_dirty.txt"), "user-uncommitted-work\n", "utf-8");
      const preExisting = getDirtyGitPaths(tempDir);
      expect(preExisting.has("user_dirty.txt")).toBe(true);

      const ctx = makeContext(tempDir, {
        preExistingDirtyFiles: preExisting,
        changedFiles: new Set(["tracked.txt", "agent_created.txt"])
      });

      // Agent modifies tracked.txt and creates agent_created.txt
      await fs.writeFile(path.join(tempDir, "tracked.txt"), "agent-modified\n", "utf-8");
      await fs.writeFile(path.join(tempDir, "agent_created.txt"), "new-file\n", "utf-8");

      const status = JSON.parse(await gitStatusTool.run({}, ctx));
      expect(status.clean).toBe(false);
      expect(status.agentOwnedFiles).toContain("tracked.txt");
      expect(status.preExistingDirtyFiles).toContain("user_dirty.txt");

      const diffText = await gitDiffTool.run({ path: "tracked.txt" }, ctx);
      expect(diffText).toContain("-base1");
      expect(diffText).toContain("+agent-modified");

      // Rollback explicitly requested on all paths including user_dirty.txt
      const rollback = JSON.parse(
        await gitRollbackTool.run(
          { paths: ["tracked.txt", "agent_created.txt", "user_dirty.txt"] },
          ctx
        )
      );
      expect(rollback.restored).toContain("tracked.txt");
      expect(rollback.deleted).toContain("agent_created.txt");
      expect(rollback.skipped.length).toBe(1);
      expect(rollback.skipped[0].path).toBe("user_dirty.txt");

      // Verify tracked.txt reverted, agent_created.txt deleted, user_dirty.txt preserved!
      expect((await fs.readFile(path.join(tempDir, "tracked.txt"), "utf-8")).replace(/\r\n/g, "\n")).toBe("base1\n");
      expect(fsSync.existsSync(path.join(tempDir, "agent_created.txt"))).toBe(false);
      expect(await fs.readFile(path.join(tempDir, "user_dirty.txt"), "utf-8")).toBe(
        "user-uncommitted-work\n"
      );
    });
  });
});
