import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { Tool, ToolExecutionContext } from "./types";

function runGit(args: string[], cwd: string): { ok: true; stdout: string } | { ok: false; error: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 5 * 1024 * 1024
    });
    return { ok: true, stdout };
  } catch (err: any) {
    const stderr = err?.stderr ? String(err.stderr).trim() : err?.message || "Git command failed";
    return { ok: false, error: stderr };
  }
}

export function isGitRepository(cwd: string): boolean {
  const res = runGit(["rev-parse", "--is-inside-work-tree"], cwd);
  return res.ok && res.stdout.trim() === "true";
}

export function getDirtyGitPaths(cwd: string): Set<string> {
  const dirty = new Set<string>();
  const res = runGit(["status", "--porcelain=v1"], cwd);
  if (!res.ok) return dirty;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    const rawPath = line.slice(3).trim();
    // Handle renames: "old -> new"
    const arrowIdx = rawPath.indexOf(" -> ");
    const filePath = (arrowIdx >= 0 ? rawPath.slice(arrowIdx + 4) : rawPath).replace(/\\/g, "/");
    if (filePath) dirty.add(filePath);
  }
  return dirty;
}

export const gitStatusTool: Tool = {
  name: "git_status",
  description:
    "Inspect Git repository status, current branch, staged/unstaged/untracked files, recent commits, and distinguish agent-modified files from pre-existing user changes.",
  input_schema: {
    type: "object",
    properties: {
      recentCommits: {
        type: "integer",
        description: "Number of recent commits to include (default 5, max 20)."
      }
    }
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(args: { recentCommits?: number }, context?: ToolExecutionContext): string {
    const cwd = context?.cwd || process.cwd();
    if (!isGitRepository(cwd)) {
      return "Error: Current workspace is not a Git repository.";
    }

    const branchRes = runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
    const branch = branchRes.ok ? branchRes.stdout.trim() : "unknown";

    const statusRes = runGit(["status", "--porcelain=v1"], cwd);
    if (!statusRes.ok) {
      return `Error: Failed to read git status: ${statusRes.error}`;
    }

    const staged: string[] = [];
    const unstaged: string[] = [];
    const untracked: string[] = [];

    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (!line || line.length < 4) continue;
      const x = line[0];
      const y = line[1];
      const filePath = line.slice(3).trim().replace(/\\/g, "/");
      if (x === "?" && y === "?") {
        untracked.push(filePath);
      } else {
        if (x !== " " && x !== "?") staged.push(`${x} ${filePath}`);
        if (y !== " " && y !== "?") unstaged.push(`${y} ${filePath}`);
      }
    }

    const commitCount = Math.max(1, Math.min(args?.recentCommits ?? 5, 20));
    const logRes = runGit(["log", `-n`, String(commitCount), "--oneline"], cwd);
    const recentCommits = logRes.ok
      ? logRes.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];

    const agentOwnedFiles = context?.changedFiles ? Array.from(context.changedFiles) : [];
    const preExistingDirtyFiles = context?.preExistingDirtyFiles
      ? Array.from(context.preExistingDirtyFiles)
      : [];

    return JSON.stringify(
      {
        branch,
        clean: staged.length === 0 && unstaged.length === 0 && untracked.length === 0,
        staged,
        unstaged,
        untracked,
        agentOwnedFiles,
        preExistingDirtyFiles,
        recentCommits
      },
      null,
      2
    );
  }
};

export const gitDiffTool: Tool = {
  name: "git_diff",
  description:
    "Inspect Git diff for working tree or staged changes, optionally filtered to a specific file path or stat summary.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Optional relative file path to diff."
      },
      staged: {
        type: "boolean",
        description: "If true, show staged changes (--staged)."
      },
      statOnly: {
        type: "boolean",
        description: "If true, show only --stat summary."
      },
      maxChars: {
        type: "integer",
        description: "Maximum diff output characters (default 16000)."
      }
    }
  },
  isMutating: false,
  metadata: { effect: "read", concurrency: "parallel", idempotent: true },
  run(
    args: { path?: string; staged?: boolean; statOnly?: boolean; maxChars?: number },
    context?: ToolExecutionContext
  ): string {
    const cwd = context?.cwd || process.cwd();
    if (!isGitRepository(cwd)) {
      return "Error: Current workspace is not a Git repository.";
    }

    const gitArgs = ["diff"];
    if (args?.staged) gitArgs.push("--staged");
    if (args?.statOnly) gitArgs.push("--stat");
    if (args?.path) {
      gitArgs.push("--", args.path);
    }

    const res = runGit(gitArgs, cwd);
    if (!res.ok) {
      return `Error: Failed to compute git diff: ${res.error}`;
    }

    if (!res.stdout.trim()) {
      return "No differences found.";
    }

    const maxChars = Math.max(500, Math.min(args?.maxChars ?? 16_000, 64_000));
    if (res.stdout.length > maxChars) {
      return (
        res.stdout.slice(0, maxChars) +
        `\n\n[Diff truncated at ${maxChars} of ${res.stdout.length} chars. Pass a specific 'path' or 'statOnly: true'.]`
      );
    }

    return res.stdout;
  }
};

export const gitRollbackTool: Tool = {
  name: "git_rollback",
  description:
    "Safely roll back agent-owned file modifications or untracked files without discarding pre-existing user changes.",
  input_schema: {
    type: "object",
    properties: {
      paths: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional list of relative paths to roll back. If omitted, rolls back all agent-owned changes from the current run."
      },
      reason: {
        type: "string",
        description: "Optional reason for rolling back these changes."
      }
    }
  },
  isMutating: true,
  metadata: { effect: "write", concurrency: "serial", idempotent: true },
  run(
    args: { paths?: string[]; reason?: string },
    context?: ToolExecutionContext
  ): string {
    const cwd = context?.cwd || process.cwd();
    if (!isGitRepository(cwd)) {
      return "Error: Current workspace is not a Git repository.";
    }

    const agentChanged = context?.changedFiles;
    const preExistingDirty = context?.preExistingDirtyFiles;

    const targetPaths: string[] =
      args?.paths && args.paths.length > 0
        ? args.paths.map((p) => path.relative(cwd, path.resolve(cwd, p)).replace(/\\/g, "/"))
        : agentChanged
        ? Array.from(agentChanged)
        : [];

    if (targetPaths.length === 0) {
      return "No agent-owned changes to roll back.";
    }

    const restored: string[] = [];
    const deleted: string[] = [];
    const skipped: Array<{ path: string; reason: string }> = [];

    for (const relPath of targetPaths) {
      if (agentChanged && !agentChanged.has(relPath)) {
        skipped.push({
          path: relPath,
          reason: "Not owned by current agent run; pre-existing user work preserved."
        });
        continue;
      }

      if (preExistingDirty && preExistingDirty.has(relPath)) {
        skipped.push({
          path: relPath,
          reason: "File had pre-existing uncommitted user changes before this run; refusing to overwrite."
        });
        continue;
      }

      // Check if tracked by git
      const trackedRes = runGit(["ls-files", "--error-unmatch", "--", relPath], cwd);
      if (trackedRes.ok) {
        const checkoutRes = runGit(["checkout", "HEAD", "--", relPath], cwd);
        if (checkoutRes.ok) {
          restored.push(relPath);
          agentChanged?.delete(relPath);
        } else {
          skipped.push({ path: relPath, reason: checkoutRes.error });
        }
      } else {
        // Untracked file created during run
        const absPath = path.resolve(cwd, relPath);
        if (fs.existsSync(absPath)) {
          fs.unlinkSync(absPath);
          deleted.push(relPath);
          agentChanged?.delete(relPath);
        } else {
          skipped.push({ path: relPath, reason: "File does not exist on disk." });
        }
      }
    }

    return JSON.stringify(
      {
        status: skipped.length === 0 ? "success" : "partial",
        restored,
        deleted,
        skipped
      },
      null,
      2
    );
  }
};
