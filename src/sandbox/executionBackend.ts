import { spawn, ChildProcess } from "child_process";
import * as path from "path";
import { SecretScanner } from "../guardrails/secretScanner";

export interface SandboxProfile {
  backend: "local" | "docker";
  networkAccess: "allow" | "deny";
  workspaceOnly: boolean;
  envAllowlist: string[];
  limitations: string[];
}

export interface ExecutionRequest {
  command: string;
  cwd: string;
  timeoutMs?: number;
  maxOutputChars?: number;
  signal?: AbortSignal;
  envAllowlist?: string[];
  extraEnv?: Record<string, string>;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface ExecutionResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  output: string;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  profile: SandboxProfile;
}

export interface ExecutionJob {
  jobId: string;
  pid?: number;
  completion: Promise<ExecutionResult>;
}

export interface ExecutionBackend {
  execute(input: ExecutionRequest): Promise<ExecutionResult>;
  start(input: ExecutionRequest): Promise<ExecutionJob>;
  terminate(jobId: string): Promise<void>;
  getProfile(): SandboxProfile;
}

export const DEFAULT_ENV_ALLOWLIST = [
  "PATH",
  "Path",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "TEMP",
  "TMP",
  "SystemRoot",
  "SYSTEMROOT",
  "ComSpec",
  "COMSPEC",
  "PATHEXT",
  "LANG",
  "LC_ALL",
  "TERM",
  "BUN_INSTALL",
  "NODE_ENV",
  "FORCE_COLOR",
  "NO_COLOR"
];

export function buildAllowlistedEnv(
  allowlist: string[] = DEFAULT_ENV_ALLOWLIST,
  extraEnv?: Record<string, string>
): Record<string, string> {
  const env: Record<string, string> = {};
  const allowedUpper = new Set(allowlist.map((k) => k.toUpperCase()));
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && allowedUpper.has(key.toUpperCase())) {
      env[key] = value;
    }
  }
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      env[key] = value;
    }
  }
  return env;
}

export async function terminateProcessTree(pid: number, child?: ChildProcess): Promise<void> {
  if (!pid || pid <= 0) {
    try {
      child?.kill("SIGKILL");
    } catch {}
    return;
  }

  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true
      });
      const fallbackTimer = setTimeout(() => {
        try {
          child?.kill("SIGKILL");
        } catch {}
        done();
      }, 800);
      killer.on("close", () => {
        clearTimeout(fallbackTimer);
        done();
      });
      killer.on("error", () => {
        clearTimeout(fallbackTimer);
        try {
          child?.kill("SIGKILL");
        } catch {}
        done();
      });
    });
    try {
      child?.kill("SIGKILL");
    } catch {}
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }

  await new Promise((r) => setTimeout(r, 150));

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited
    }
  }
}

function truncateOutput(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const keep = Math.floor(maxChars / 2);
  const omitted = text.length - keep * 2;
  return {
    text: `${text.slice(0, keep)}\n\n... [Output truncated. ${omitted} characters omitted] ...\n\n${text.slice(text.length - keep)}`,
    truncated: true
  };
}

export class LocalExecutionBackend implements ExecutionBackend {
  private activeJobs = new Map<string, { child: ChildProcess; abortFn: (reason: "aborted" | "timeout") => Promise<void> }>();

  getProfile(): SandboxProfile {
    return {
      backend: "local",
      networkAccess: "allow",
      workspaceOnly: false,
      envAllowlist: [...DEFAULT_ENV_ALLOWLIST],
      limitations: [
        "Local process execution relies on PathPolicy/CommandPolicy rather than OS container/filesystem namespaces."
      ]
    };
  }

  async execute(input: ExecutionRequest): Promise<ExecutionResult> {
    const job = await this.start(input);
    return job.completion;
  }

  async start(input: ExecutionRequest): Promise<ExecutionJob> {
    const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const cwd = path.resolve(input.cwd);
    const timeoutMs = input.timeoutMs ?? 60_000;
    const maxOutputChars = input.maxOutputChars ?? 10_000;
    const env = buildAllowlistedEnv(input.envAllowlist || DEFAULT_ENV_ALLOWLIST, input.extraEnv);
    const profile = this.getProfile();

    if (input.signal?.aborted) {
      return {
        jobId,
        completion: Promise.resolve({
          exitCode: null,
          stdout: "",
          stderr: "",
          output: "",
          timedOut: false,
          aborted: true,
          truncated: false,
          profile
        })
      };
    }

    const shellCmd = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", input.command] : ["-c", input.command];

    const child = spawn(shellCmd, shellArgs, {
      cwd,
      env,
      detached: process.platform !== "win32",
      windowsHide: true,
      windowsVerbatimArguments: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdoutRaw = "";
    let stderrRaw = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const triggerStop = async (reason: "aborted" | "timeout") => {
      if (settled) return;
      if (reason === "timeout") timedOut = true;
      if (reason === "aborted") aborted = true;
      if (child.pid) {
        await terminateProcessTree(child.pid, child);
      } else {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    };

    const onAbort = () => {
      void triggerStop("aborted");
    };

    if (input.signal) {
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        void triggerStop("timeout");
      }, timeoutMs);
    }

    this.activeJobs.set(jobId, { child, abortFn: triggerStop });

    const completion = new Promise<ExecutionResult>((resolve) => {
      const maxCapture = maxOutputChars * 4;

      child.stdout?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf-8");
        if (stdoutRaw.length < maxCapture) {
          stdoutRaw += text;
        }
        input.onStdout?.(SecretScanner.redact(text));
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf-8");
        if (stderrRaw.length < maxCapture) {
          stderrRaw += text;
        }
        input.onStderr?.(SecretScanner.redact(text));
      });

      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (input.signal) input.signal.removeEventListener("abort", onAbort);
        this.activeJobs.delete(jobId);

        const redactedStdout = SecretScanner.redact(stdoutRaw);
        const redactedStderr = SecretScanner.redact(stderrRaw);
        const combined = redactedStdout + redactedStderr;
        const { text: boundedOutput, truncated } = truncateOutput(combined, maxOutputChars);

        resolve({
          exitCode: code,
          stdout: redactedStdout,
          stderr: redactedStderr,
          output: boundedOutput,
          timedOut,
          aborted,
          truncated,
          profile
        });
      };

      child.on("close", (code) => finish(code));
      child.on("error", (err) => {
        stderrRaw += err.message;
        finish(1);
      });
    });

    return {
      jobId,
      pid: child.pid,
      completion
    };
  }

  async terminate(jobId: string): Promise<void> {
    const job = this.activeJobs.get(jobId);
    if (job) {
      await job.abortFn("aborted");
    }
  }
}

export class DockerExecutionBackend implements ExecutionBackend {
  private local = new LocalExecutionBackend();
  private image: string;
  private networkAccess: "allow" | "deny";
  private memoryLimit: string;
  private cpuLimit: string;
  private pidsLimit: number;

  constructor(options?: {
    image?: string;
    networkAccess?: "allow" | "deny";
    memoryLimit?: string;
    cpuLimit?: string;
    pidsLimit?: number;
  }) {
    this.image = options?.image || "node:20-alpine";
    this.networkAccess = options?.networkAccess || "deny";
    this.memoryLimit = options?.memoryLimit || "512m";
    this.cpuLimit = options?.cpuLimit || "1";
    this.pidsLimit = options?.pidsLimit ?? 64;
  }

  getProfile(): SandboxProfile {
    return {
      backend: "docker",
      networkAccess: this.networkAccess,
      workspaceOnly: true,
      envAllowlist: [...DEFAULT_ENV_ALLOWLIST],
      limitations: [
        `Requires Docker daemon and image '${this.image}'.`
      ]
    };
  }

  async execute(input: ExecutionRequest): Promise<ExecutionResult> {
    const job = await this.start(input);
    return job.completion;
  }

  async start(input: ExecutionRequest): Promise<ExecutionJob> {
    const workspace = path.resolve(input.cwd);
    const networkFlag = this.networkAccess === "deny" ? "--network=none" : "";
    const escapedCmd = input.command.replace(/"/g, '\\"');
    const dockerCmd = [
      "docker run --rm",
      networkFlag,
      `--memory=${this.memoryLimit}`,
      `--cpus=${this.cpuLimit}`,
      `--pids-limit=${this.pidsLimit}`,
      `-v "${workspace}:/workspace"`,
      "-w /workspace",
      this.image,
      `/bin/sh -c "${escapedCmd}"`
    ]
      .filter(Boolean)
      .join(" ");

    const job = await this.local.start({
      ...input,
      command: dockerCmd
    });

    return {
      ...job,
      completion: job.completion.then((res) => ({
        ...res,
        profile: this.getProfile()
      }))
    };
  }

  async terminate(jobId: string): Promise<void> {
    await this.local.terminate(jobId);
  }
}
