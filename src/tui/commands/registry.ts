import { CommandDefinition } from "./types";

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export class CommandRegistry {
  private byId = new Map<string, CommandDefinition>();
  private lookup = new Map<string, CommandDefinition>();

  public register(definition: CommandDefinition): void {
    const id = definition.id.toLowerCase();
    const name = definition.name.toLowerCase().replace(/^\//, "");

    if (this.byId.has(id)) {
      throw new Error(`Duplicate command ID registered: "${definition.id}"`);
    }
    if (this.lookup.has(name)) {
      throw new Error(`Duplicate command name registered: "${name}"`);
    }

    const normalizedAliases = (definition.aliases || []).map((a) =>
      a.toLowerCase().replace(/^\//, "")
    );
    for (const alias of normalizedAliases) {
      if (this.lookup.has(alias)) {
        throw new Error(
          `Duplicate command alias "${alias}" for command "${definition.id}"`
        );
      }
    }

    const normalizedDef: CommandDefinition = {
      ...definition,
      id,
      name,
      aliases: normalizedAliases
    };

    this.byId.set(id, normalizedDef);
    this.lookup.set(name, normalizedDef);
    for (const alias of normalizedAliases) {
      this.lookup.set(alias, normalizedDef);
    }
  }

  public registerMany(definitions: CommandDefinition[]): void {
    for (const def of definitions) {
      this.register(def);
    }
  }

  public resolve(nameOrAlias: string): CommandDefinition | undefined {
    const key = nameOrAlias.trim().toLowerCase().replace(/^\//, "");
    return this.lookup.get(key);
  }

  public listAll(): CommandDefinition[] {
    return Array.from(this.byId.values());
  }

  public listPaletteActions(): CommandDefinition[] {
    return this.listAll().filter((cmd) => cmd.showInPalette !== false);
  }

  public search(query: string): CommandDefinition[] {
    const q = query.trim().toLowerCase().replace(/^\//, "");
    const all = this.listAll();
    if (!q) return all;

    const scored: Array<{ cmd: CommandDefinition; score: number }> = [];
    for (const cmd of all) {
      if (cmd.name === q || cmd.aliases?.includes(q)) {
        scored.push({ cmd, score: 0 });
      } else if (cmd.name.startsWith(q)) {
        scored.push({ cmd, score: 1 });
      } else if (cmd.aliases?.some((a) => a.startsWith(q))) {
        scored.push({ cmd, score: 2 });
      } else if (
        cmd.name.includes(q) ||
        cmd.aliases?.some((a) => a.includes(q)) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.category.toLowerCase().includes(q)
      ) {
        scored.push({ cmd, score: 3 });
      }
    }

    scored.sort((a, b) => a.score - b.score || a.cmd.name.localeCompare(b.cmd.name));
    return scored.map((s) => s.cmd);
  }

  public getClosestMatches(query: string, limit: number = 3): CommandDefinition[] {
    const q = query.trim().toLowerCase().replace(/^\//, "");
    if (!q) return this.listAll().slice(0, limit);

    return this.listAll()
      .map((cmd) => ({
        cmd,
        dist: Math.min(
          levenshtein(q, cmd.name),
          ...(cmd.aliases || []).map((a) => levenshtein(q, a))
        )
      }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, limit)
      .map((entry) => entry.cmd);
  }
}
