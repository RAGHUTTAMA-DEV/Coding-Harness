import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { WorkspaceTracker } from "../utils/workspaceTracker";
import { Agent } from "../agent";
import { ChatModelClient } from "../client";

describe("WorkspaceTracker & shell-edit file tracking", () => {
  let tempDir: string;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-ws-tracker-"));
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test("preserves pre-existing files in baseline and detects added/modified/deleted files", () => {
    const preExisting = path.join(tempDir, "existing.txt");
    fs.writeFileSync(preExisting, "initial content", "utf-8");

    const tracker = new WorkspaceTracker(tempDir);
    tracker.captureBaseline();

    // No changes yet
    expect(tracker.detectChangesSinceLastCheck().allChanged).toEqual([]);

    // Modify existing, add new, then delete
    fs.writeFileSync(preExisting, "updated content", "utf-8");
    const addedFile = path.join(tempDir, "new.txt");
    fs.writeFileSync(addedFile, "new file", "utf-8");

    const delta1 = tracker.detectChangesSinceLastCheck();
    expect(delta1.modified).toContain("existing.txt");
    expect(delta1.added).toContain("new.txt");

    fs.unlinkSync(addedFile);
    const delta2 = tracker.detectChangesSinceLastCheck();
    expect(delta2.deleted).toContain("new.txt");
  });

  test("Agent tracks shell-mediated edits in filesChanged and invalidates stale reads", async () => {
    const targetFile = path.join(tempDir, "notes.txt");
    fs.writeFileSync(targetFile, "hello world", "utf-8");

    let step = 0;
    const invalidated: string[] = [];

    const mockClient: ChatModelClient = {
      async chatStream() {
        step++;
        if (step === 1) {
          return {
            role: "assistant",
            content: "Reading file",
            tool_calls: [{ id: "r1", function: { name: "read_file", arguments: { path: targetFile } } }]
          };
        }
        if (step === 2) {
          return {
            role: "assistant",
            content: "Modifying via shell",
            tool_calls: [
              {
                id: "sh1",
                function: {
                  name: "run_command",
                  arguments: { command: `bun -e "require('fs').writeFileSync('notes.txt', 'modified by shell')"` }
                }
              }
            ]
          };
        }
        return { role: "assistant", content: "Done." };
      }
    };

    const agent = new Agent({
      client: mockClient,
      cwd: tempDir,
      autoConfirm: true,
      headless: true,
      enableVerification: false
    });

    await agent.run("Modify notes.txt via shell", {
      onStaleReadInvalidated: (p) => invalidated.push(path.resolve(p))
    });

    expect(agent.getFilesChanged()).toContain("notes.txt");
    expect(invalidated).toContain(path.resolve(targetFile));
  });
});
