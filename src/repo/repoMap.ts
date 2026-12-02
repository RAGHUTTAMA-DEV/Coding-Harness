import * as fs from "fs";
import * as path from "path";
import { RepoIndex } from "./repoIndex";

export interface RepoMapSummary {
  workspaceDir: string;
  totalFiles: number;
  languages: Array<{ language: string; files: number }>;
  packageManagers: string[];
  entryPoints: string[];
  scripts: Record<string, string>;
  directories: {
    source: string[];
    tests: string[];
    config: string[];
  };
  keyModules: Array<{
    path: string;
    language: string;
    importedByCount: number;
    importsCount: number;
    exports: string[];
  }>;
}

export function isTestFilePath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  const base = path.posix.basename(lower);
  return (
    base.includes(".test.") ||
    base.includes(".spec.") ||
    base.startsWith("test_") ||
    base.endsWith("_test.py") ||
    base.endsWith("_test.go") ||
    lower.includes("/tests/") ||
    lower.startsWith("tests/") ||
    lower.includes("/__tests__/") ||
    lower.startsWith("test/")
  );
}

export function buildRepoMap(workspaceDir: string, index: RepoIndex, maxModules = 15): RepoMapSummary {
  index.refresh();
  const files = index.getFiles();

  // 1. Language breakdown
  const langCounts = new Map<string, number>();
  for (const f of files) {
    if (f.language === "other") continue;
    langCounts.set(f.language, (langCounts.get(f.language) || 0) + 1);
  }
  const languages = Array.from(langCounts.entries())
    .map(([language, count]) => ({ language, files: count }))
    .sort((a, b) => b.files - a.files);

  // 2. Package managers & scripts
  const packageManagers: string[] = [];
  const entryPoints = new Set<string>();
  const scripts: Record<string, string> = {};

  const exists = (rel: string) => fs.existsSync(path.join(workspaceDir, rel));

  if (exists("bun.lock") || exists("bun.lockb")) packageManagers.push("bun");
  if (exists("pnpm-lock.yaml")) packageManagers.push("pnpm");
  if (exists("yarn.lock")) packageManagers.push("yarn");
  if (exists("package-lock.json") || (exists("package.json") && packageManagers.length === 0)) {
    packageManagers.push("npm");
  }
  if (exists("Cargo.toml")) packageManagers.push("cargo");
  if (exists("go.mod")) packageManagers.push("go");
  if (exists("pyproject.toml") || exists("requirements.txt") || exists("setup.py")) {
    packageManagers.push(exists("uv.lock") ? "uv" : exists("poetry.lock") ? "poetry" : "pip");
  }
  if (exists("pom.xml")) packageManagers.push("maven");
  if (exists("build.gradle") || exists("build.gradle.kts")) packageManagers.push("gradle");

  const pkgJsonPath = path.join(workspaceDir, "package.json");
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8"));
      if (typeof pkg.main === "string") entryPoints.add(pkg.main);
      if (typeof pkg.module === "string") entryPoints.add(pkg.module);
      if (typeof pkg.bin === "string") entryPoints.add(pkg.bin);
      if (pkg.bin && typeof pkg.bin === "object") {
        for (const v of Object.values(pkg.bin)) {
          if (typeof v === "string") entryPoints.add(v);
        }
      }
      if (pkg.scripts && typeof pkg.scripts === "object") {
        for (const [k, v] of Object.entries(pkg.scripts)) {
          if (typeof v === "string") scripts[k] = v;
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  for (const candidate of [
    "src/index.ts",
    "src/index.js",
    "src/main.ts",
    "src/main.rs",
    "src/lib.rs",
    "main.go",
    "cmd/main.go",
    "main.py",
    "app.py",
    "src/app.py"
  ]) {
    if (index.getFile(candidate)) {
      entryPoints.add(candidate);
    }
  }

  // 3. Directory classification
  const sourceDirs = new Set<string>();
  const testDirs = new Set<string>();
  const configFiles = new Set<string>();

  for (const f of files) {
    const topDir = f.relPath.includes("/") ? f.relPath.split("/")[0] : ".";
    if (isTestFilePath(f.relPath)) {
      if (topDir !== ".") testDirs.add(topDir);
    } else if (
      ["json", "yaml", "toml"].includes(f.language) ||
      f.relPath.endsWith(".config.ts") ||
      f.relPath.endsWith(".config.js")
    ) {
      if (!f.relPath.includes("/")) configFiles.add(f.relPath);
    } else if (topDir !== ".") {
      sourceDirs.add(topDir);
    }
  }

  // 4. Fan-in / Fan-out dependency ranking
  const fanIn = new Map<string, number>();
  for (const f of files) {
    for (const imp of f.imports) {
      if (imp.resolvedPath) {
        fanIn.set(imp.resolvedPath, (fanIn.get(imp.resolvedPath) || 0) + 1);
      }
    }
  }

  const keyModules = files
    .filter((f) => !isTestFilePath(f.relPath) && f.symbols.length + f.imports.length > 0)
    .map((f) => ({
      path: f.relPath,
      language: f.language,
      importedByCount: fanIn.get(f.relPath) || 0,
      importsCount: f.imports.length,
      exports: f.exports.slice(0, 8)
    }))
    .sort((a, b) => b.importedByCount - a.importedByCount || b.exports.length - a.exports.length)
    .slice(0, maxModules);

  return {
    workspaceDir,
    totalFiles: files.length,
    languages,
    packageManagers,
    entryPoints: Array.from(entryPoints),
    scripts,
    directories: {
      source: Array.from(sourceDirs).sort(),
      tests: Array.from(testDirs).sort(),
      config: Array.from(configFiles).sort()
    },
    keyModules
  };
}
