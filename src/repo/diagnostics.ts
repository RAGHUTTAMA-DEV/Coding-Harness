import * as fs from "fs";
import * as path from "path";
import { ExecutionBackend, LocalExecutionBackend } from "../sandbox/executionBackend";

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface DiagnosticItem {
  file: string;
  line: number;
  column?: number;
  severity: DiagnosticSeverity;
  code?: string;
  message: string;
  source: string;
}

export interface DiagnosticRunResult {
  passed: boolean;
  providersRun: string[];
  skippedProviders: Array<{ name: string; reason: string }>;
  diagnostics: DiagnosticItem[];
  rawSummary?: string;
}

export interface DiagnosticProvider {
  name: string;
  detect(workspaceDir: string, targetPath?: string): boolean;
  run(options: {
    workspaceDir: string;
    targetPath?: string;
    backend: ExecutionBackend;
    signal?: AbortSignal;
  }): Promise<{
    executed: boolean;
    skipReason?: string;
    exitCode: number | null;
    diagnostics: DiagnosticItem[];
    rawOutput: string;
  }>;
}

/**
 * Parses common compiler/linter output formats across languages (TS/JS, Go, Rust, Python, GCC/Clang, ESLint)
 * into normalized DiagnosticItem entries.
 */
export function parseCompilerDiagnostics(
  rawOutput: string,
  workspaceDir: string,
  source: string
): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const lines = rawOutput.split(/\r?\n/);

  const normalizeFile = (rawFile: string): string => {
    const trimmed = rawFile.trim();
    const resolved = path.isAbsolute(trimmed) ? trimmed : path.resolve(workspaceDir, trimmed);
    const rel = path.relative(workspaceDir, resolved).replace(/\\/g, "/");
    return rel.startsWith("..") ? trimmed.replace(/\\/g, "/") : rel;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // 1. TypeScript / MSBuild: path/file.ts(12,5): error TS2322: Type ...
    const parenMatch = line.match(
      /^(.+?)\((\d+),(\d+)\):\s*(error|warning|info)\s+([A-Za-z0-9_-]+)?:\s*(.+)$/i
    );
    if (parenMatch) {
      items.push({
        file: normalizeFile(parenMatch[1]),
        line: Number(parenMatch[2]),
        column: Number(parenMatch[3]),
        severity: parenMatch[4].toLowerCase() as DiagnosticSeverity,
        code: parenMatch[5],
        message: parenMatch[6].trim(),
        source
      });
      continue;
    }

    // 2. Colon format: file:line:col: [severity:] message (Go, Rust, Mypy, Ruff, Flake8, GCC, ESLint)
    const colonMatch = line.match(
      /^([A-Za-z]:[^:]+|[^:\s][^:]*):(\d+)(?::(\d+))?:\s*(?:(error|warning|note|info)\s*(?:\[([^\]]+)\])?:\s*)?(.+)$/i
    );
    if (colonMatch && !line.startsWith("http://") && !line.startsWith("https://")) {
      const rawSev = (colonMatch[4] || "error").toLowerCase();
      const severity: DiagnosticSeverity =
        rawSev === "warning" ? "warning" : rawSev === "note" || rawSev === "info" ? "info" : "error";
      items.push({
        file: normalizeFile(colonMatch[1]),
        line: Number(colonMatch[2]),
        column: colonMatch[3] ? Number(colonMatch[3]) : undefined,
        severity,
        code: colonMatch[5],
        message: colonMatch[6].trim(),
        source
      });
      continue;
    }

    // 3. Python traceback / py_compile: File "foo.py", line 10
    const pyMatch = line.match(/^File\s+"([^"]+)",\s+line\s+(\d+)/);
    if (pyMatch) {
      const nextLine = lines[i + 1]?.trim() || "";
      const errLine = lines[i + 2]?.trim() || "";
      const msg = [nextLine, errLine].filter(Boolean).join(" — ") || "Python syntax/runtime error";
      items.push({
        file: normalizeFile(pyMatch[1]),
        line: Number(pyMatch[2]),
        severity: "error",
        message: msg,
        source
      });
    }
  }

  return items;
}

function commandExistsInWorkspaceOrPath(bin: string, workspaceDir: string): boolean {
  const localBin = path.join(
    workspaceDir,
    "node_modules",
    ".bin",
    process.platform === "win32" ? `${bin}.cmd` : bin
  );
  if (fs.existsSync(localBin)) return true;

  const pathEnv = process.env.PATH || process.env.Path || "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      if (fs.existsSync(path.join(dir, bin + ext))) {
        return true;
      }
    }
  }
  return false;
}

function createCommandProvider(config: {
  name: string;
  binary: string;
  detect: (workspaceDir: string, targetPath?: string) => boolean;
  buildCommand: (workspaceDir: string, targetPath?: string) => string;
}): DiagnosticProvider {
  return {
    name: config.name,
    detect: config.detect,
    async run({ workspaceDir, targetPath, backend, signal }) {
      if (!commandExistsInWorkspaceOrPath(config.binary, workspaceDir)) {
        return {
          executed: false,
          skipReason: `Tool '${config.binary}' not found in workspace or PATH.`,
          exitCode: null,
          diagnostics: [],
          rawOutput: ""
        };
      }
      const command = config.buildCommand(workspaceDir, targetPath);
      const res = await backend.execute({
        command,
        cwd: workspaceDir,
        timeoutMs: 45_000,
        maxOutputChars: 32_000,
        signal
      });
      const diagnostics = parseCompilerDiagnostics(res.output, workspaceDir, config.name);
      return {
        executed: true,
        exitCode: res.exitCode,
        diagnostics,
        rawOutput: res.output
      };
    }
  };
}

// In-process syntax provider (works for JS/TS/JSX/TSX/JSON without external tools)
const inProcessSyntaxProvider: DiagnosticProvider = {
  name: "in-process-syntax",
  detect(_workspaceDir: string, targetPath?: string) {
    if (!targetPath) return false;
    const ext = path.extname(targetPath).toLowerCase();
    return [".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".json"].includes(ext);
  },
  async run({ workspaceDir, targetPath }) {
    if (!targetPath) {
      return { executed: false, skipReason: "No targetPath", exitCode: 0, diagnostics: [], rawOutput: "" };
    }
    const absPath = path.resolve(workspaceDir, targetPath);
    if (!fs.existsSync(absPath)) {
      return { executed: false, skipReason: `File not found: ${targetPath}`, exitCode: 1, diagnostics: [], rawOutput: "" };
    }
    const relPath = path.relative(workspaceDir, absPath).replace(/\\/g, "/");
    const ext = path.extname(absPath).toLowerCase();
    const content = fs.readFileSync(absPath, "utf-8");

    if (ext === ".json") {
      try {
        JSON.parse(content);
        return { executed: true, exitCode: 0, diagnostics: [], rawOutput: "" };
      } catch (err: any) {
        return {
          executed: true,
          exitCode: 1,
          diagnostics: [{ file: relPath, line: 1, severity: "error", message: err.message, source: "in-process-syntax" }],
          rawOutput: err.message
        };
      }
    }

    const loader = ext === ".tsx" ? "tsx" : ext === ".jsx" ? "jsx" : ext.startsWith(".ts") || ext === ".mts" || ext === ".cts" ? "ts" : "js";
    try {
      new Bun.Transpiler({ loader }).transformSync(content);
      return { executed: true, exitCode: 0, diagnostics: [], rawOutput: "" };
    } catch (err: any) {
      const line = typeof err?.position?.line === "number" ? err.position.line : 1;
      const column = typeof err?.position?.column === "number" ? err.position.column : undefined;
      return {
        executed: true,
        exitCode: 1,
        diagnostics: [{ file: relPath, line, column, severity: "error", message: err?.message || String(err), source: "in-process-syntax" }],
        rawOutput: err?.message || String(err)
      };
    }
  }
};

export const BUILTIN_DIAGNOSTIC_PROVIDERS: DiagnosticProvider[] = [
  inProcessSyntaxProvider,
  createCommandProvider({
    name: "typescript",
    binary: "tsc",
    detect: (dir, targetPath) =>
      fs.existsSync(path.join(dir, "tsconfig.json")) ||
      Boolean(targetPath && /\.(ts|tsx|mts|cts)$/i.test(targetPath)),
    buildCommand: (dir) => {
      const localTsc = path.join(dir, "node_modules", ".bin", "tsc");
      const bin = fs.existsSync(localTsc) || fs.existsSync(`${localTsc}.cmd`) ? localTsc : "tsc";
      return `"${bin}" --noEmit --pretty false`;
    }
  }),
  createCommandProvider({
    name: "rust-cargo",
    binary: "cargo",
    detect: (dir, targetPath) =>
      fs.existsSync(path.join(dir, "Cargo.toml")) || Boolean(targetPath && targetPath.endsWith(".rs")),
    buildCommand: () => "cargo check --message-format=short"
  }),
  createCommandProvider({
    name: "go-vet",
    binary: "go",
    detect: (dir, targetPath) =>
      fs.existsSync(path.join(dir, "go.mod")) || Boolean(targetPath && targetPath.endsWith(".go")),
    buildCommand: () => "go vet ./..."
  }),
  createCommandProvider({
    name: "python-pyright",
    binary: "pyright",
    detect: (dir, targetPath) =>
      (fs.existsSync(path.join(dir, "pyproject.toml")) ||
        fs.existsSync(path.join(dir, "pyrightconfig.json")) ||
        Boolean(targetPath && targetPath.endsWith(".py"))) &&
      commandExistsInWorkspaceOrPath("pyright", dir),
    buildCommand: (_dir, targetPath) => (targetPath ? `pyright "${targetPath}"` : "pyright")
  }),
  createCommandProvider({
    name: "python-mypy",
    binary: "mypy",
    detect: (dir, targetPath) =>
      (fs.existsSync(path.join(dir, "pyproject.toml")) ||
        fs.existsSync(path.join(dir, "mypy.ini")) ||
        Boolean(targetPath && targetPath.endsWith(".py"))) &&
      commandExistsInWorkspaceOrPath("mypy", dir),
    buildCommand: (_dir, targetPath) => (targetPath ? `mypy "${targetPath}"` : "mypy .")
  }),
  createCommandProvider({
    name: "python-compile",
    binary: "python",
    detect: (_dir, targetPath) => Boolean(targetPath && targetPath.endsWith(".py")),
    buildCommand: (_dir, targetPath) => `python -m py_compile "${targetPath}"`
  })
];

export class DiagnosticsEngine {
  private providers: DiagnosticProvider[];

  constructor(providers: DiagnosticProvider[] = BUILTIN_DIAGNOSTIC_PROVIDERS) {
    this.providers = [...providers];
  }

  public registerProvider(provider: DiagnosticProvider): void {
    this.providers.push(provider);
  }

  public async run(options: {
    workspaceDir: string;
    targetPath?: string;
    customCommand?: string;
    backend?: ExecutionBackend;
    signal?: AbortSignal;
  }): Promise<DiagnosticRunResult> {
    const workspaceDir = path.resolve(options.workspaceDir);
    const backend = options.backend || new LocalExecutionBackend();
    const providersRun: string[] = [];
    const skippedProviders: Array<{ name: string; reason: string }> = [];
    const allDiagnostics: DiagnosticItem[] = [];
    let anyFailedWithoutStructuredItems = false;
    let lastRawOutput = "";

    // If caller supplied an explicit diagnostic command (any language/linter)
    if (options.customCommand) {
      const res = await backend.execute({
        command: options.customCommand,
        cwd: workspaceDir,
        timeoutMs: 45_000,
        maxOutputChars: 32_000,
        signal: options.signal
      });
      providersRun.push(`custom:${options.customCommand}`);
      const parsed = parseCompilerDiagnostics(res.output, workspaceDir, "custom");
      allDiagnostics.push(...parsed);
      if (res.exitCode !== 0 && parsed.length === 0) {
        anyFailedWithoutStructuredItems = true;
        lastRawOutput = res.output;
      }
    } else {
      for (const provider of this.providers) {
        if (!provider.detect(workspaceDir, options.targetPath)) continue;
        const result = await provider.run({
          workspaceDir,
          targetPath: options.targetPath,
          backend,
          signal: options.signal
        });
        if (!result.executed) {
          skippedProviders.push({
            name: provider.name,
            reason: result.skipReason || "Unavailable"
          });
          continue;
        }
        providersRun.push(provider.name);
        allDiagnostics.push(...result.diagnostics);
        if (result.exitCode !== 0 && result.diagnostics.length === 0) {
          anyFailedWithoutStructuredItems = true;
          lastRawOutput = result.rawOutput;
        }
      }
    }

    // Filter to targetPath if requested
    let filtered = allDiagnostics;
    if (options.targetPath) {
      const targetRel = path
        .relative(workspaceDir, path.resolve(workspaceDir, options.targetPath))
        .replace(/\\/g, "/");
      const matching = allDiagnostics.filter((d) => d.file === targetRel);
      if (matching.length > 0 || allDiagnostics.length === 0) {
        filtered = matching;
      }
    }

    const hasErrors = filtered.some((d) => d.severity === "error") || anyFailedWithoutStructuredItems;
    return {
      passed: providersRun.length > 0 && !hasErrors,
      providersRun,
      skippedProviders,
      diagnostics: filtered,
      rawSummary: anyFailedWithoutStructuredItems ? lastRawOutput.slice(0, 4000) : undefined
    };
  }
}
