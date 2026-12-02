import * as fs from "fs";
import * as path from "path";
import { IndexedSymbol, RepoIndex, SymbolKind } from "./repoIndex";

export interface SymbolLocation extends IndexedSymbol {
  file: string;
  language: string;
}

export interface SymbolReference {
  file: string;
  line: number;
  text: string;
  isDefinition: boolean;
}

export function getFileOutline(
  index: RepoIndex,
  workspaceDir: string,
  filePath: string
): { file: string; language: string; symbols: IndexedSymbol[] } | null {
  const abs = path.resolve(workspaceDir, filePath);
  const rel = path.relative(workspaceDir, abs).replace(/\\/g, "/");
  index.refreshFile(rel);
  const entry = index.getFile(rel);
  if (!entry) return null;
  return {
    file: entry.relPath,
    language: entry.language,
    symbols: entry.symbols
  };
}

export function searchWorkspaceSymbols(
  index: RepoIndex,
  query: string,
  options?: { kind?: SymbolKind; language?: string; exportedOnly?: boolean; limit?: number }
): SymbolLocation[] {
  index.refresh();
  const q = query.trim().toLowerCase();
  const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
  const results: SymbolLocation[] = [];

  for (const file of index.getFiles()) {
    if (options?.language && file.language !== options.language) continue;
    for (const sym of file.symbols) {
      if (options?.kind && sym.kind !== options.kind) continue;
      if (options?.exportedOnly && !sym.exported) continue;
      if (q && !sym.name.toLowerCase().includes(q)) continue;
      results.push({
        ...sym,
        file: file.relPath,
        language: file.language
      });
    }
  }

  // Rank exact matches first, then prefix matches, then exported
  results.sort((a, b) => {
    const aExact = a.name.toLowerCase() === q ? 1 : 0;
    const bExact = b.name.toLowerCase() === q ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;

    const aPrefix = a.name.toLowerCase().startsWith(q) ? 1 : 0;
    const bPrefix = b.name.toLowerCase().startsWith(q) ? 1 : 0;
    if (aPrefix !== bPrefix) return bPrefix - aPrefix;

    if (a.exported !== b.exported) return a.exported ? -1 : 1;
    return a.file.localeCompare(b.file) || a.line - b.line;
  });

  return results.slice(0, limit);
}

export function findSymbolDefinitions(
  index: RepoIndex,
  workspaceDir: string,
  symbolName: string,
  fromFile?: string
): SymbolLocation[] {
  index.refresh();
  const matches: Array<{ loc: SymbolLocation; score: number }> = [];

  let fromRel: string | undefined;
  let importedTargets = new Set<string>();
  if (fromFile) {
    const abs = path.resolve(workspaceDir, fromFile);
    fromRel = path.relative(workspaceDir, abs).replace(/\\/g, "/");
    const sourceEntry = index.getFile(fromRel);
    if (sourceEntry) {
      for (const imp of sourceEntry.imports) {
        if (imp.resolvedPath) importedTargets.add(imp.resolvedPath);
      }
    }
  }

  for (const file of index.getFiles()) {
    for (const sym of file.symbols) {
      if (sym.name !== symbolName) continue;
      let score = 0;
      if (fromRel && file.relPath === fromRel) score += 100;
      else if (importedTargets.has(file.relPath)) score += 50;
      if (sym.exported) score += 20;

      matches.push({
        loc: { ...sym, file: file.relPath, language: file.language },
        score
      });
    }
  }

  matches.sort((a, b) => b.score - a.score || a.loc.file.localeCompare(b.loc.file) || a.loc.line - b.loc.line);
  return matches.map((m) => m.loc);
}

export function findSymbolReferences(
  index: RepoIndex,
  workspaceDir: string,
  symbolName: string,
  options?: { pathPrefix?: string; limit?: number }
): SymbolReference[] {
  index.refresh();
  const limit = Math.max(1, Math.min(options?.limit ?? 100, 300));
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\b${escaped}\\b`);
  const refs: SymbolReference[] = [];

  for (const file of index.getFiles()) {
    if (options?.pathPrefix && !file.relPath.startsWith(options.pathPrefix.replace(/\\/g, "/"))) {
      continue;
    }
    if (["json", "markdown", "other"].includes(file.language)) continue;

    const defLines = new Set(
      file.symbols.filter((s) => s.name === symbolName).map((s) => s.line)
    );

    const absPath = path.join(workspaceDir, file.relPath);
    let content: string;
    try {
      content = fs.readFileSync(absPath, "utf-8");
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (pattern.test(lines[i])) {
        refs.push({
          file: file.relPath,
          line: i + 1,
          text: lines[i].trim().slice(0, 160),
          isDefinition: defLines.has(i + 1)
        });
        if (refs.length >= limit) return refs;
      }
    }
  }

  return refs;
}
