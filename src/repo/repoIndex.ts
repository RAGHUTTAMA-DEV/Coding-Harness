import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

export type SymbolKind =
  | "function"
  | "class"
  | "method"
  | "interface"
  | "type"
  | "enum"
  | "struct"
  | "trait"
  | "variable"
  | "module";

export interface IndexedSymbol {
  name: string;
  kind: SymbolKind;
  line: number;
  endLine?: number;
  exported: boolean;
  signature?: string;
  container?: string;
}

export interface IndexedImport {
  specifier: string;
  resolvedPath?: string;
  line?: number;
}

export interface IndexedFile {
  relPath: string;
  language: string;
  mtimeMs: number;
  size: number;
  contentHash: string;
  lineCount: number;
  imports: IndexedImport[];
  exports: string[];
  symbols: IndexedSymbol[];
}

export interface RepoIndexData {
  version: number;
  workspaceDir: string;
  updatedAt: number;
  files: Record<string, IndexedFile>;
}

export interface LanguageAnalyzer {
  language: string;
  extensions: string[];
  analyze(content: string, relPath: string): {
    imports: IndexedImport[];
    exports: string[];
    symbols: IndexedSymbol[];
  };
}

const INDEX_VERSION = 1;
const MAX_INDEX_FILE_BYTES = 1024 * 1024; // 1 MB cap per file
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".harness",
  ".sessions",
  ".eval_results",
  "dist",
  "build",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".mypy_cache",
  ".pytest_cache",
  ".next",
  "coverage",
  ".gemini"
]);

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".cs": "csharp",
  ".c": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".h": "c",
  ".hpp": "cpp",
  ".swift": "swift",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".md": "markdown",
  ".sh": "shell",
  ".ps1": "powershell"
};

export function detectLanguage(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] || "other";
}

// ==========================================
// Language Analyzers (Pluggable)
// ==========================================

const tsJsAnalyzer: LanguageAnalyzer = {
  language: "typescript",
  extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
  analyze(content: string, relPath: string) {
    const imports: IndexedImport[] = [];
    const exports: string[] = [];
    const symbols: IndexedSymbol[] = [];
    const lines = content.split(/\r?\n/);

    // 1. Use Bun.Transpiler.scanImports when available for accurate ES/CJS import discovery
    try {
      const ext = path.extname(relPath).toLowerCase();
      const loader =
        ext === ".tsx"
          ? "tsx"
          : ext === ".jsx"
          ? "jsx"
          : ext.startsWith(".ts") || ext === ".mts" || ext === ".cts"
          ? "ts"
          : "js";
      const transpiler = new Bun.Transpiler({ loader });
      const scanned = transpiler.scanImports(content);
      for (const imp of scanned) {
        if (imp.path) {
          imports.push({ specifier: imp.path });
        }
      }
    } catch {
      // Fallback regex scan if file has partial syntax errors
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/(?:import|export)\s+.*?\s+from\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/);
        if (m) {
          imports.push({ specifier: m[1] || m[2], line: i + 1 });
        }
      }
    }

    // 2. Extract top-level & class member symbols
    let currentClass: string | undefined;
    let classBraceDepth = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      const lineNum = i + 1;

      if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

      const isExported = /^export\s+/.test(trimmed);

      // Track class brace depth for methods
      if (currentClass) {
        const opens = (line.match(/\{/g) || []).length;
        const closes = (line.match(/\}/g) || []).length;
        classBraceDepth += opens - closes;
        if (classBraceDepth <= 0) {
          currentClass = undefined;
          classBraceDepth = 0;
        }
      }

      const fnMatch = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/);
      if (fnMatch) {
        symbols.push({ name: fnMatch[1], kind: "function", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(fnMatch[1]);
        continue;
      }

      const classMatch = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/);
      if (classMatch) {
        symbols.push({ name: classMatch[1], kind: "class", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(classMatch[1]);
        currentClass = classMatch[1];
        classBraceDepth = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (classBraceDepth <= 0) classBraceDepth = 1;
        continue;
      }

      const ifaceMatch = trimmed.match(/^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/);
      if (ifaceMatch) {
        symbols.push({ name: ifaceMatch[1], kind: "interface", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(ifaceMatch[1]);
        continue;
      }

      const typeMatch = trimmed.match(/^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/);
      if (typeMatch) {
        symbols.push({ name: typeMatch[1], kind: "type", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(typeMatch[1]);
        continue;
      }

      const enumMatch = trimmed.match(/^(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/);
      if (enumMatch) {
        symbols.push({ name: enumMatch[1], kind: "enum", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(enumMatch[1]);
        continue;
      }

      const varFnMatch = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/);
      if (varFnMatch) {
        symbols.push({ name: varFnMatch[1], kind: "function", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(varFnMatch[1]);
        continue;
      }

      const exportConstMatch = trimmed.match(/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/);
      if (exportConstMatch) {
        symbols.push({ name: exportConstMatch[1], kind: "variable", line: lineNum, exported: true, signature: trimmed.slice(0, 120) });
        exports.push(exportConstMatch[1]);
        continue;
      }

      if (currentClass) {
        const methodMatch = trimmed.match(/^(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^\{]+)?\s*\{/);
        if (
          methodMatch &&
          !["if", "for", "while", "switch", "catch", "constructor"].includes(methodMatch[1])
        ) {
          symbols.push({
            name: methodMatch[1],
            kind: "method",
            line: lineNum,
            exported: false,
            container: currentClass,
            signature: trimmed.slice(0, 120)
          });
        }
      }
    }

    return { imports, exports: Array.from(new Set(exports)), symbols };
  }
};

const pythonAnalyzer: LanguageAnalyzer = {
  language: "python",
  extensions: [".py"],
  analyze(content: string) {
    const imports: IndexedImport[] = [];
    const exports: string[] = [];
    const symbols: IndexedSymbol[] = [];
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      const lineNum = i + 1;
      if (!trimmed || trimmed.startsWith("#")) continue;

      const fromImp = trimmed.match(/^from\s+([\w.]+)\s+import\s+/);
      if (fromImp) {
        imports.push({ specifier: fromImp[1], line: lineNum });
        continue;
      }
      const imp = trimmed.match(/^import\s+([\w.,\s]+)/);
      if (imp) {
        for (const mod of imp[1].split(",")) {
          const clean = mod.trim().split(/\s+as\s+/)[0].trim();
          if (clean) imports.push({ specifier: clean, line: lineNum });
        }
        continue;
      }

      const indent = line.length - line.trimStart().length;
      const classMatch = trimmed.match(/^class\s+([A-Za-z_]\w*)/);
      if (classMatch) {
        const isExported = indent === 0 && !classMatch[1].startsWith("_");
        symbols.push({ name: classMatch[1], kind: "class", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(classMatch[1]);
        continue;
      }

      const fnMatch = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (fnMatch) {
        const isTopLevel = indent === 0;
        const isExported = isTopLevel && !fnMatch[1].startsWith("_");
        symbols.push({
          name: fnMatch[1],
          kind: isTopLevel ? "function" : "method",
          line: lineNum,
          exported: isExported,
          signature: trimmed.slice(0, 120)
        });
        if (isExported) exports.push(fnMatch[1]);
      }
    }

    return { imports, exports, symbols };
  }
};

const goAnalyzer: LanguageAnalyzer = {
  language: "go",
  extensions: [".go"],
  analyze(content: string) {
    const imports: IndexedImport[] = [];
    const exports: string[] = [];
    const symbols: IndexedSymbol[] = [];
    const lines = content.split(/\r?\n/);

    let inImportBlock = false;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const lineNum = i + 1;
      if (!trimmed || trimmed.startsWith("//")) continue;

      if (trimmed.startsWith("import (")) {
        inImportBlock = true;
        continue;
      }
      if (inImportBlock) {
        if (trimmed === ")") {
          inImportBlock = false;
          continue;
        }
        const m = trimmed.match(/"([^"]+)"/);
        if (m) imports.push({ specifier: m[1], line: lineNum });
        continue;
      }
      const singleImp = trimmed.match(/^import\s+(?:[\w.]+\s+)?"([^"]+)"/);
      if (singleImp) {
        imports.push({ specifier: singleImp[1], line: lineNum });
        continue;
      }

      const fnMatch = trimmed.match(/^func\s+(?:\([^)]+\)\s+)?([A-Za-z_]\w*)\s*\(/);
      if (fnMatch) {
        const isExported = /^[A-Z]/.test(fnMatch[1]);
        symbols.push({ name: fnMatch[1], kind: "function", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(fnMatch[1]);
        continue;
      }

      const typeMatch = trimmed.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/);
      if (typeMatch) {
        const isExported = /^[A-Z]/.test(typeMatch[1]);
        symbols.push({
          name: typeMatch[1],
          kind: typeMatch[2] === "interface" ? "interface" : "struct",
          line: lineNum,
          exported: isExported,
          signature: trimmed.slice(0, 120)
        });
        if (isExported) exports.push(typeMatch[1]);
      }
    }

    return { imports, exports, symbols };
  }
};

const rustAnalyzer: LanguageAnalyzer = {
  language: "rust",
  extensions: [".rs"],
  analyze(content: string) {
    const imports: IndexedImport[] = [];
    const exports: string[] = [];
    const symbols: IndexedSymbol[] = [];
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const lineNum = i + 1;
      if (!trimmed || trimmed.startsWith("//")) continue;

      const useMatch = trimmed.match(/^(?:pub\s+)?use\s+([^;]+);/);
      if (useMatch) {
        imports.push({ specifier: useMatch[1].trim(), line: lineNum });
        continue;
      }

      const modMatch = trimmed.match(/^(?:pub\s+)?mod\s+([A-Za-z_]\w*)\s*;/);
      if (modMatch) {
        imports.push({ specifier: modMatch[1], line: lineNum });
        continue;
      }

      const isExported = /^pub(?:\([^)]*\))?\s+/.test(trimmed);
      const fnMatch = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/);
      if (fnMatch) {
        symbols.push({ name: fnMatch[1], kind: "function", line: lineNum, exported: isExported, signature: trimmed.slice(0, 120) });
        if (isExported) exports.push(fnMatch[1]);
        continue;
      }

      const itemMatch = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/);
      if (itemMatch) {
        symbols.push({
          name: itemMatch[2],
          kind: itemMatch[1] as SymbolKind,
          line: lineNum,
          exported: isExported,
          signature: trimmed.slice(0, 120)
        });
        if (isExported) exports.push(itemMatch[2]);
      }
    }

    return { imports, exports, symbols };
  }
};

const DEFAULT_ANALYZERS: LanguageAnalyzer[] = [
  tsJsAnalyzer,
  pythonAnalyzer,
  goAnalyzer,
  rustAnalyzer
];

// ==========================================
// Incremental Repository Index
// ==========================================

export class RepoIndex {
  private workspaceDir: string;
  private cachePath: string;
  private analyzers: Map<string, LanguageAnalyzer> = new Map();
  private data: RepoIndexData;
  private loaded = false;

  constructor(workspaceDir: string, customAnalyzers: LanguageAnalyzer[] = []) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.cachePath = path.join(this.workspaceDir, ".harness", "repo-index.json");

    for (const analyzer of [...DEFAULT_ANALYZERS, ...customAnalyzers]) {
      for (const ext of analyzer.extensions) {
        this.analyzers.set(ext.toLowerCase(), analyzer);
      }
    }

    this.data = {
      version: INDEX_VERSION,
      workspaceDir: this.workspaceDir,
      updatedAt: 0,
      files: {}
    };
  }

  public registerAnalyzer(analyzer: LanguageAnalyzer): void {
    for (const ext of analyzer.extensions) {
      this.analyzers.set(ext.toLowerCase(), analyzer);
    }
  }

  public loadFromCache(): boolean {
    if (this.loaded) return true;
    try {
      if (fs.existsSync(this.cachePath)) {
        const raw = fs.readFileSync(this.cachePath, "utf-8");
        const parsed = JSON.parse(raw) as RepoIndexData;
        if (parsed && parsed.version === INDEX_VERSION && parsed.files) {
          this.data = parsed;
          this.loaded = true;
          return true;
        }
      }
    } catch {
      // Corrupt or unreadable cache; start fresh
    }
    this.loaded = true;
    return false;
  }

  public saveToCache(): void {
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      fs.writeFileSync(this.cachePath, JSON.stringify(this.data), "utf-8");
    } catch {
      // Non-fatal if cache cannot be written
    }
  }

  /**
   * Incrementally scans the workspace, re-indexing only new/modified files and pruning deleted ones.
   */
  public refresh(options?: { persist?: boolean }): {
    totalFiles: number;
    reindexed: number;
    pruned: number;
    unchanged: number;
  } {
    this.loadFromCache();

    const discovered = this.scanWorkspaceFiles();
    const discoveredSet = new Set(discovered);
    let reindexed = 0;
    let unchanged = 0;
    let pruned = 0;

    // Prune deleted files
    for (const existingRel of Object.keys(this.data.files)) {
      if (!discoveredSet.has(existingRel)) {
        delete this.data.files[existingRel];
        pruned++;
      }
    }

    // Check added or modified files
    for (const relPath of discovered) {
      const absPath = path.join(this.workspaceDir, relPath);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absPath);
      } catch {
        continue;
      }

      const prev = this.data.files[relPath];
      if (prev && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) {
        unchanged++;
        continue;
      }

      const indexed = this.indexSingleFile(relPath, absPath, stat);
      if (indexed) {
        this.data.files[relPath] = indexed;
        reindexed++;
      }
    }

    this.resolveRelativeImports();
    this.data.updatedAt = Date.now();

    if (options?.persist !== false && (reindexed > 0 || pruned > 0 || !fs.existsSync(this.cachePath))) {
      this.saveToCache();
    }

    return {
      totalFiles: Object.keys(this.data.files).length,
      reindexed,
      pruned,
      unchanged
    };
  }

  /**
   * Incrementally refreshes a single file path (used after edit_file / write_file).
   */
  public refreshFile(filePath: string): void {
    this.loadFromCache();
    const absPath = path.resolve(this.workspaceDir, filePath);
    const relPath = path.relative(this.workspaceDir, absPath).replace(/\\/g, "/");
    if (relPath.startsWith("..")) return;

    if (!fs.existsSync(absPath)) {
      delete this.data.files[relPath];
      return;
    }

    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile()) return;
      const indexed = this.indexSingleFile(relPath, absPath, stat);
      if (indexed) {
        this.data.files[relPath] = indexed;
        this.resolveImportsForFile(indexed);
        this.data.updatedAt = Date.now();
      }
    } catch {
      // Ignore transient errors
    }
  }

  public getFiles(): IndexedFile[] {
    return Object.values(this.data.files);
  }

  public getFile(relPath: string): IndexedFile | undefined {
    const normalized = relPath.replace(/\\/g, "/");
    return this.data.files[normalized];
  }

  private scanWorkspaceFiles(): string[] {
    const results: string[] = [];
    if (!fs.existsSync(this.workspaceDir)) return results;

    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (entry.isFile()) {
          const relPath = path.relative(this.workspaceDir, fullPath).replace(/\\/g, "/");
          results.push(relPath);
        }
      }
    };

    walk(this.workspaceDir);
    return results;
  }

  private indexSingleFile(relPath: string, absPath: string, stat: fs.Stats): IndexedFile | null {
    const language = detectLanguage(relPath);
    if (stat.size > MAX_INDEX_FILE_BYTES) {
      return {
        relPath,
        language,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        contentHash: `stat:${stat.size}:${stat.mtimeMs}`,
        lineCount: 0,
        imports: [],
        exports: [],
        symbols: []
      };
    }

    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(absPath);
    } catch {
      return null;
    }

    // Skip binary files
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    if (sample.includes(0)) {
      return null;
    }

    const contentHash = crypto.createHash("sha256").update(buffer).digest("hex");
    const content = buffer.toString("utf-8");
    const lineCount = content === "" ? 0 : content.split(/\r?\n/).length;

    const ext = path.extname(relPath).toLowerCase();
    const analyzer = this.analyzers.get(ext);
    const analysis = analyzer ? analyzer.analyze(content, relPath) : { imports: [], exports: [], symbols: [] };

    return {
      relPath,
      language,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      contentHash,
      lineCount,
      imports: analysis.imports,
      exports: analysis.exports,
      symbols: analysis.symbols
    };
  }

  private resolveRelativeImports(): void {
    for (const file of Object.values(this.data.files)) {
      this.resolveImportsForFile(file);
    }
  }

  private resolveImportsForFile(file: IndexedFile): void {
    const dir = path.posix.dirname(file.relPath);
    const candidateExts = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".py", ".go", ".rs"];

    for (const imp of file.imports) {
      if (imp.specifier.startsWith(".")) {
        const base = path.posix.normalize(path.posix.join(dir, imp.specifier));
        for (const ext of candidateExts) {
          const candidate = base + ext;
          if (this.data.files[candidate]) {
            imp.resolvedPath = candidate;
            break;
          }
          const indexCandidate = path.posix.join(base, `index${ext}`);
          if (ext !== "" && this.data.files[indexCandidate]) {
            imp.resolvedPath = indexCandidate;
            break;
          }
        }
      } else if (file.language === "python") {
        // Resolve local python module dot-paths like "app.utils" -> "app/utils.py"
        const modPath = imp.specifier.replace(/\./g, "/");
        if (this.data.files[`${modPath}.py`]) {
          imp.resolvedPath = `${modPath}.py`;
        } else if (this.data.files[`${modPath}/__init__.py`]) {
          imp.resolvedPath = `${modPath}/__init__.py`;
        }
      }
    }
  }
}
