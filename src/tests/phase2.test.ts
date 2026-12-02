import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { RepoIndex } from "../repo/repoIndex";
import { parseCompilerDiagnostics, DiagnosticsEngine } from "../repo/diagnostics";
import {
  repoMapTool,
  symbolOutlineTool,
  symbolSearchTool,
  findDefinitionTool,
  findReferencesTool,
  diagnosticsTool,
  selectTestsTool
} from "../tools/repo";
import { ToolExecutionContext } from "../tools/types";

function makeCtx(cwd: string): ToolExecutionContext {
  return {
    runId: "phase2-test",
    cwd,
    client: {} as any,
    agentId: "agent-1",
    delegationDepth: 0,
    maxDelegationDepth: 2
  };
}

describe("Phase 2: Repository Intelligence (Multi-Language)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "harness-phase2-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("1. Incremental indexing caches files and only re-indexes modified or deleted files", async () => {
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.writeFile(path.join(tempDir, "src", "a.ts"), "export function alpha() { return 1; }\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "src", "b.py"), "def beta():\n    return 2\n", "utf-8");

    const index1 = new RepoIndex(tempDir);
    const first = index1.refresh();
    expect(first.totalFiles).toBe(2);
    expect(first.reindexed).toBe(2);

    // Reload from disk cache with no changes
    const index2 = new RepoIndex(tempDir);
    const second = index2.refresh();
    expect(second.totalFiles).toBe(2);
    expect(second.reindexed).toBe(0);
    expect(second.unchanged).toBe(2);

    // Modify one file (ensure mtime/size changes)
    await fs.writeFile(
      path.join(tempDir, "src", "a.ts"),
      "export function alpha() { return 42; }\nexport function gamma() {}\n",
      "utf-8"
    );
    const third = index2.refresh();
    expect(third.reindexed).toBe(1);
    expect(third.unchanged).toBe(1);

    // Delete one file
    await fs.unlink(path.join(tempDir, "src", "b.py"));
    const fourth = index2.refresh();
    expect(fourth.pruned).toBe(1);
    expect(fourth.totalFiles).toBe(1);
  });

  test("2. Repository map detects languages, package managers, entry points, and module fan-in", async () => {
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "tests"), { recursive: true });

    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({
        name: "polyglot-app",
        main: "src/index.ts",
        scripts: { test: "bun test" }
      }),
      "utf-8"
    );
    await fs.writeFile(path.join(tempDir, "bun.lock"), "", "utf-8");
    await fs.writeFile(path.join(tempDir, "pyproject.toml"), "[project]\nname='pyapp'\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "src", "core.ts"), "export function shared() {}\n", "utf-8");
    await fs.writeFile(
      path.join(tempDir, "src", "index.ts"),
      "import { shared } from './core';\nexport function main() { return shared(); }\n",
      "utf-8"
    );
    await fs.writeFile(path.join(tempDir, "src", "worker.py"), "def run_worker():\n    pass\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "tests", "core.test.ts"), "import { shared } from '../src/core';\n", "utf-8");

    const map = JSON.parse(await repoMapTool.run({}, makeCtx(tempDir)));
    expect(map.packageManagers).toContain("bun");
    expect(map.packageManagers).toContain("pip");
    expect(map.entryPoints).toContain("src/index.ts");
    expect(map.scripts.test).toBe("bun test");
    expect(map.languages.some((l: any) => l.language === "typescript")).toBe(true);
    expect(map.languages.some((l: any) => l.language === "python")).toBe(true);
    expect(map.keyModules[0].path).toBe("src/core.ts");
    expect(map.keyModules[0].importedByCount).toBe(2);
  });

  test("3. Symbol outline, search, find_definition, and find_references work across TS, Python, Go, and Rust", async () => {
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });

    await fs.writeFile(
      path.join(tempDir, "src", "math.ts"),
      "export class Calculator {\n  add(a: number, b: number) {\n    return a + b;\n  }\n}\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "app.ts"),
      "import { Calculator } from './math';\nconst calc = new Calculator();\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "helper.py"),
      "class PyHelper:\n    def compute(self):\n        return 1\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "server.go"),
      "package main\ntype ServerConfig struct {\n  Port int\n}\nfunc StartServer() {}\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "lib.rs"),
      "pub struct Engine {}\npub fn init_engine() {}\n",
      "utf-8"
    );

    const ctx = makeCtx(tempDir);

    const pyOutline = JSON.parse(await symbolOutlineTool.run({ path: "src/helper.py" }, ctx));
    expect(pyOutline.language).toBe("python");
    expect(pyOutline.symbols.some((s: any) => s.name === "PyHelper" && s.kind === "class")).toBe(true);
    expect(pyOutline.symbols.some((s: any) => s.name === "compute" && s.kind === "method")).toBe(true);

    const goSearch = JSON.parse(await symbolSearchTool.run({ query: "Server", language: "go" }, ctx));
    expect(goSearch.count).toBe(2);

    const rsSearch = JSON.parse(await symbolSearchTool.run({ query: "engine", language: "rust" }, ctx));
    expect(rsSearch.count).toBe(2);

    const defs = JSON.parse(
      await findDefinitionTool.run({ symbol: "Calculator", fromFile: "src/app.ts" }, ctx)
    );
    expect(defs.count).toBe(1);
    expect(defs.definitions[0].file).toBe("src/math.ts");

    const refs = JSON.parse(await findReferencesTool.run({ symbol: "Calculator" }, ctx));
    expect(refs.count).toBe(3); // class decl, import, new Calculator()
    expect(refs.references.some((r: any) => r.file === "src/math.ts" && r.isDefinition)).toBe(true);
    expect(refs.references.some((r: any) => r.file === "src/app.ts" && !r.isDefinition)).toBe(true);
  });

  test("4. Language-agnostic diagnostics parses TS, Go/Rust/Python formats and runs custom/in-process checks", async () => {
    const sampleOut = [
      `src/app.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.`,
      `src/main.go:14:2: error: undefined: fmt.Printl`,
      `src/lib.rs:22:9: warning[unused_variables]: unused variable: x`,
      `File "app/worker.py", line 7`,
      `    def broken(:`,
      `SyntaxError: invalid syntax`
    ].join("\n");

    const parsed = parseCompilerDiagnostics(sampleOut, tempDir, "multi");
    expect(parsed.length).toBe(4);
    expect(parsed[0]).toMatchObject({ file: "src/app.ts", line: 10, column: 5, code: "TS2322", severity: "error" });
    expect(parsed[1]).toMatchObject({ file: "src/main.go", line: 14, column: 2, severity: "error" });
    expect(parsed[2]).toMatchObject({ file: "src/lib.rs", line: 22, column: 9, severity: "warning", code: "unused_variables" });
    expect(parsed[3]).toMatchObject({ file: "app/worker.py", line: 7, severity: "error" });

    // Test in-process syntax diagnostics on broken TS file
    await fs.writeFile(path.join(tempDir, "broken.ts"), "export const x = (;\n", "utf-8");
    const diagRes = JSON.parse(await diagnosticsTool.run({ path: "broken.ts" }, makeCtx(tempDir)));
    expect(diagRes.passed).toBe(false);
    expect(diagRes.providersRun).toContain("in-process-syntax");
    expect(diagRes.diagnostics.length).toBeGreaterThan(0);

    // Test custom command diagnostics (simulating any language linter)
    const customRes = JSON.parse(
      await diagnosticsTool.run(
        {
          command: `bun -e "console.error('src/foo.py:3:1: error: missing return'); process.exit(1);"`
        },
        makeCtx(tempDir)
      )
    );
    expect(customRes.passed).toBe(false);
    expect(customRes.diagnostics[0]).toMatchObject({
      file: "src/foo.py",
      line: 3,
      column: 1,
      severity: "error"
    });
  });

  test("5. Dependency-aware test selection maps transitive imports and enforces full-suite fallback on config changes", async () => {
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "tests"), { recursive: true });

    await fs.writeFile(path.join(tempDir, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }), "utf-8");
    await fs.writeFile(path.join(tempDir, "bun.lock"), "", "utf-8");

    await fs.writeFile(path.join(tempDir, "src", "core.ts"), "export const val = 1;\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "src", "service.ts"), "import { val } from './core';\nexport const s = val;\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "src", "other.ts"), "export const o = 2;\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "tests", "service.test.ts"), "import { s } from '../src/service';\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "tests", "other.test.ts"), "import { o } from '../src/other';\n", "utf-8");

    const ctx = makeCtx(tempDir);

    // Changing core.ts transitively selects tests/service.test.ts, not tests/other.test.ts
    const focused = JSON.parse(await selectTestsTool.run({ changedFiles: ["src/core.ts"] }, ctx));
    expect(focused.selectedTests).toEqual(["tests/service.test.ts"]);
    expect(focused.suggestedFocusedCommand).toBe(`bun test "tests/service.test.ts"`);
    expect(focused.suggestedFullCommand).toBe("bun test");

    // Changing package.json requires full suite
    const configChange = JSON.parse(await selectTestsTool.run({ changedFiles: ["package.json"] }, ctx));
    expect(configChange.requiresFullSuite).toBe(true);
    expect(configChange.selectedTests.length).toBe(2);
  });
});
