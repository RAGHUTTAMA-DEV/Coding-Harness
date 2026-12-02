import * as fs from "fs";
import * as path from "path";
import { RepoIndex } from "./repoIndex";
import { isTestFilePath } from "./repoMap";

export interface TestSelectionResult {
  changedFiles: string[];
  selectedTests: string[];
  allTestFilesCount: number;
  requiresFullSuite: boolean;
  reason: string;
  suggestedFocusedCommand?: string;
  suggestedFullCommand?: string;
}

const GLOBAL_CONFIG_FILES = new Set([
  "package.json",
  "tsconfig.json",
  "bun.lock",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "cargo.toml",
  "go.mod",
  "pyproject.toml",
  "requirements.txt",
  "pytest.ini",
  "setup.py"
]);

function detectFullTestCommand(workspaceDir: string): string | undefined {
  const exists = (rel: string) => fs.existsSync(path.join(workspaceDir, rel));

  if (exists("package.json")) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(workspaceDir, "package.json"), "utf-8"));
      if (pkg?.scripts?.test) {
        if (exists("bun.lock") || exists("bun.lockb")) return "bun test";
        if (exists("pnpm-lock.yaml")) return "pnpm test";
        if (exists("yarn.lock")) return "yarn test";
        return "npm test";
      }
    } catch {
      // Ignore
    }
  }
  if (exists("Cargo.toml")) return "cargo test";
  if (exists("go.mod")) return "go test ./...";
  if (exists("pyproject.toml") || exists("pytest.ini") || exists("requirements.txt")) return "pytest";
  return undefined;
}

function buildFocusedCommand(
  workspaceDir: string,
  selectedTests: string[],
  fullCmd?: string
): string | undefined {
  if (selectedTests.length === 0) return undefined;
  const quoted = selectedTests.map((t) => `"${t}"`).join(" ");
  if (fullCmd?.startsWith("bun test")) return `bun test ${quoted}`;
  if (fullCmd === "pytest") return `pytest ${quoted}`;
  if (fullCmd === "go test ./...") {
    const dirs = Array.from(new Set(selectedTests.map((t) => `./${path.posix.dirname(t)}`)));
    return `go test ${dirs.join(" ")}`;
  }
  if (fs.existsSync(path.join(workspaceDir, "bun.lock"))) return `bun test ${quoted}`;
  return undefined;
}

export function selectAffectedTests(
  workspaceDir: string,
  index: RepoIndex,
  changedFiles: string[]
): TestSelectionResult {
  index.refresh();
  const allFiles = index.getFiles();
  const allTestFiles = allFiles.filter((f) => isTestFilePath(f.relPath)).map((f) => f.relPath);
  const fullCmd = detectFullTestCommand(workspaceDir);

  const normalizedChanged = changedFiles.map((f) =>
    path.relative(workspaceDir, path.resolve(workspaceDir, f)).replace(/\\/g, "/")
  );

  if (normalizedChanged.length === 0) {
    return {
      changedFiles: [],
      selectedTests: [],
      allTestFilesCount: allTestFiles.length,
      requiresFullSuite: true,
      reason: "No changed files specified; run full test suite.",
      suggestedFullCommand: fullCmd
    };
  }

  // Check if any global config/manifest changed
  for (const ch of normalizedChanged) {
    if (GLOBAL_CONFIG_FILES.has(path.posix.basename(ch).toLowerCase())) {
      return {
        changedFiles: normalizedChanged,
        selectedTests: allTestFiles,
        allTestFilesCount: allTestFiles.length,
        requiresFullSuite: true,
        reason: `Global configuration/manifest file '${ch}' changed; full suite is required.`,
        suggestedFullCommand: fullCmd
      };
    }
  }

  // Build reverse dependency graph: targetRelPath -> Set<dependentRelPath>
  const importedBy = new Map<string, Set<string>>();
  let hasUnresolvedLocalImports = false;

  for (const file of allFiles) {
    for (const imp of file.imports) {
      if (imp.resolvedPath) {
        if (!importedBy.has(imp.resolvedPath)) {
          importedBy.set(imp.resolvedPath, new Set());
        }
        importedBy.get(imp.resolvedPath)!.add(file.relPath);
      } else if (imp.specifier.startsWith(".")) {
        hasUnresolvedLocalImports = true;
      }
    }
  }

  const selected = new Set<string>();
  const visited = new Set<string>();
  const queue: string[] = [...normalizedChanged];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    if (isTestFilePath(current)) {
      selected.add(current);
    }

    const dependents = importedBy.get(current);
    if (dependents) {
      for (const dep of dependents) {
        if (!visited.has(dep)) queue.push(dep);
      }
    }
  }

  // Also match by naming convention (e.g., foo.ts -> foo.test.ts, foo.py -> test_foo.py)
  for (const ch of normalizedChanged) {
    const stem = path.posix.basename(ch, path.posix.extname(ch)).toLowerCase();
    for (const testRel of allTestFiles) {
      const testBase = path.posix.basename(testRel).toLowerCase();
      if (
        testBase === `${stem}.test.ts` ||
        testBase === `${stem}.test.js` ||
        testBase === `${stem}.spec.ts` ||
        testBase === `${stem}.spec.js` ||
        testBase === `test_${stem}.py` ||
        testBase === `${stem}_test.py` ||
        testBase === `${stem}_test.go`
      ) {
        selected.add(testRel);
      }
    }
  }

  const selectedList = Array.from(selected).sort();
  const requiresFullSuite =
    selectedList.length === 0 || hasUnresolvedLocalImports || selectedList.length === allTestFiles.length;

  const reason =
    selectedList.length === 0
      ? "No directly dependent test files found; fall back to full test suite."
      : hasUnresolvedLocalImports
      ? "Focused tests selected, but unresolved relative imports exist; run full suite before completion."
      : `Selected ${selectedList.length} of ${allTestFiles.length} test file(s) via dependency graph and naming conventions. Run full suite before final completion.`;

  return {
    changedFiles: normalizedChanged,
    selectedTests: selectedList,
    allTestFilesCount: allTestFiles.length,
    requiresFullSuite,
    reason,
    suggestedFocusedCommand: buildFocusedCommand(workspaceDir, selectedList, fullCmd),
    suggestedFullCommand: fullCmd
  };
}
