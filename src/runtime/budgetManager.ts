export interface BudgetLimits {
  maxIterations?: number;
  maxToolCalls?: number;
  maxExecutionTimeSeconds?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxTokens?: number;
  maxFilesChanged?: number;
  maxCostUsd?: number;
  maxDelegationDepth?: number;
}

export interface ModelPricingEntry {
  provider: string;
  model: string;
  inputPer1MTokensUsd: number;
  outputPer1MTokensUsd: number;
  cacheReadPer1MTokensUsd?: number;
  cacheWritePer1MTokensUsd?: number;
  effectiveDate: string; // ISO date
}

export interface ModelUsageSummary {
  provider: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalLatencyMs: number;
  firstTokenLatenciesMs: number[];
  estimatedCostUsd: number;
  costEstimated: boolean;
}

export interface BudgetSnapshot {
  iterations: number;
  toolCalls: number;
  elapsedSeconds: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  filesChanged: number;
  estimatedCostUsd: number;
  costIsEstimate: boolean;
  toolDurationMs: number;
  byModel: Record<string, ModelUsageSummary>;
}

export interface BudgetCheck {
  exceeded: boolean;
  dimension?: keyof BudgetLimits;
  limit?: number;
  current?: number;
  reason?: string;
}

export const DEFAULT_MODEL_PRICING: ModelPricingEntry[] = [
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    inputPer1MTokensUsd: 0.15,
    outputPer1MTokensUsd: 0.6,
    cacheReadPer1MTokensUsd: 0.0375,
    effectiveDate: "2026-01-01"
  },
  {
    provider: "gemini",
    model: "gemini-2.5-pro",
    inputPer1MTokensUsd: 1.25,
    outputPer1MTokensUsd: 10.0,
    cacheReadPer1MTokensUsd: 0.31,
    effectiveDate: "2026-01-01"
  },
  {
    provider: "openai-compatible",
    model: "gpt-4o-mini",
    inputPer1MTokensUsd: 0.15,
    outputPer1MTokensUsd: 0.6,
    effectiveDate: "2026-01-01"
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    inputPer1MTokensUsd: 3.0,
    outputPer1MTokensUsd: 15.0,
    cacheReadPer1MTokensUsd: 0.3,
    cacheWritePer1MTokensUsd: 3.75,
    effectiveDate: "2026-01-01"
  },
  {
    provider: "ollama",
    model: "*",
    inputPer1MTokensUsd: 0,
    outputPer1MTokensUsd: 0,
    effectiveDate: "2026-01-01"
  }
];

export class BudgetManager {
  private budgets: BudgetLimits;
  private pricing: ModelPricingEntry[];
  private startedAt: number;
  private iterations = 0;
  private toolCalls = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private filesChanged = 0;
  private estimatedCostUsd = 0;
  private toolDurationMs = 0;
  private byModel: Map<string, ModelUsageSummary> = new Map();

  constructor(options?: { budgets?: BudgetLimits; pricing?: ModelPricingEntry[] }) {
    this.budgets = {
      maxIterations: options?.budgets?.maxIterations ?? 100,
      maxToolCalls: options?.budgets?.maxToolCalls ?? 300,
      maxExecutionTimeSeconds: options?.budgets?.maxExecutionTimeSeconds ?? 3600,
      maxInputTokens: options?.budgets?.maxInputTokens,
      maxOutputTokens: options?.budgets?.maxOutputTokens,
      maxTokens: options?.budgets?.maxTokens ?? 200_000,
      maxFilesChanged: options?.budgets?.maxFilesChanged ?? 100,
      maxCostUsd: options?.budgets?.maxCostUsd,
      maxDelegationDepth: options?.budgets?.maxDelegationDepth ?? 2
    };
    this.pricing = options?.pricing ? [...options.pricing] : [...DEFAULT_MODEL_PRICING];
    this.startedAt = Date.now();
  }

  public getBudgets(): BudgetLimits {
    return { ...this.budgets };
  }

  public recordIteration(): void {
    this.iterations++;
  }

  public recordToolCall(durationMs = 0): void {
    this.toolCalls++;
    this.toolDurationMs += Math.max(0, durationMs);
  }

  public setFilesChanged(count: number): void {
    this.filesChanged = Math.max(0, count);
  }

  public recordModelUsage(entry: {
    provider: string;
    model: string;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    latencyMs?: number;
    firstTokenMs?: number;
  }): void {
    const inTok = Math.max(0, entry.inputTokens ?? 0);
    const outTok = Math.max(0, entry.outputTokens ?? 0);
    const cacheRead = Math.max(0, entry.cacheReadTokens ?? 0);
    const cacheWrite = Math.max(0, entry.cacheWriteTokens ?? 0);

    this.inputTokens += inTok;
    this.outputTokens += outTok;

    const key = `${entry.provider}:${entry.model}`;
    const current = this.byModel.get(key) || {
      provider: entry.provider,
      model: entry.model,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalLatencyMs: 0,
      firstTokenLatenciesMs: [],
      estimatedCostUsd: 0,
      costEstimated: false
    };

    current.requests++;
    current.inputTokens += inTok;
    current.outputTokens += outTok;
    current.cacheReadTokens += cacheRead;
    current.cacheWriteTokens += cacheWrite;
    current.totalLatencyMs += Math.max(0, entry.latencyMs ?? 0);
    if (entry.firstTokenMs !== undefined) {
      current.firstTokenLatenciesMs.push(entry.firstTokenMs);
    }

    const price = this.findPricing(entry.provider, entry.model);
    if (price) {
      const reqCost =
        (inTok / 1_000_000) * price.inputPer1MTokensUsd +
        (outTok / 1_000_000) * price.outputPer1MTokensUsd +
        (cacheRead / 1_000_000) * (price.cacheReadPer1MTokensUsd ?? 0) +
        (cacheWrite / 1_000_000) * (price.cacheWritePer1MTokensUsd ?? 0);
      current.estimatedCostUsd += reqCost;
      current.costEstimated = true;
      this.estimatedCostUsd += reqCost;
    }

    this.byModel.set(key, current);
  }

  private findPricing(provider: string, model: string): ModelPricingEntry | undefined {
    const pLower = provider.toLowerCase();
    const mLower = model.toLowerCase();
    return (
      this.pricing.find(
        (p) => p.provider.toLowerCase() === pLower && p.model.toLowerCase() === mLower
      ) ||
      this.pricing.find(
        (p) => p.provider.toLowerCase() === pLower && p.model === "*"
      )
    );
  }

  public getSnapshot(): BudgetSnapshot {
    const byModelObj: Record<string, ModelUsageSummary> = {};
    for (const [k, v] of this.byModel.entries()) {
      byModelObj[k] = { ...v, firstTokenLatenciesMs: [...v.firstTokenLatenciesMs] };
    }
    return {
      iterations: this.iterations,
      toolCalls: this.toolCalls,
      elapsedSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      totalTokens: this.inputTokens + this.outputTokens,
      filesChanged: this.filesChanged,
      estimatedCostUsd: Number(this.estimatedCostUsd.toFixed(6)),
      costIsEstimate: true,
      toolDurationMs: this.toolDurationMs,
      byModel: byModelObj
    };
  }

  public checkBudget(): BudgetCheck {
    const snap = this.getSnapshot();
    const checks: Array<[keyof BudgetLimits, number, number | undefined]> = [
      ["maxIterations", snap.iterations, this.budgets.maxIterations],
      ["maxToolCalls", snap.toolCalls, this.budgets.maxToolCalls],
      ["maxExecutionTimeSeconds", snap.elapsedSeconds, this.budgets.maxExecutionTimeSeconds],
      ["maxInputTokens", snap.inputTokens, this.budgets.maxInputTokens],
      ["maxOutputTokens", snap.outputTokens, this.budgets.maxOutputTokens],
      ["maxTokens", snap.totalTokens, this.budgets.maxTokens],
      ["maxFilesChanged", snap.filesChanged, this.budgets.maxFilesChanged],
      ["maxCostUsd", snap.estimatedCostUsd, this.budgets.maxCostUsd]
    ];

    for (const [dimension, current, limit] of checks) {
      if (limit !== undefined && current >= limit && limit > 0) {
        return {
          exceeded: true,
          dimension,
          limit,
          current,
          reason: `Budget '${dimension}' reached/exceeded (${current} >= ${limit}).`
        };
      }
      if (limit === 0 && dimension === "maxFilesChanged" && current > 0) {
        return {
          exceeded: true,
          dimension,
          limit,
          current,
          reason: `Budget 'maxFilesChanged' is 0 (${current} > 0).`
        };
      }
    }

    return { exceeded: false };
  }

  public isExceeded(): boolean {
    return this.checkBudget().exceeded;
  }

  public createChildBudgetManager(childLimits: BudgetLimits): BudgetManager {
    const snap = this.getSnapshot();
    const clamp = (parentMax: number | undefined, used: number, requested: number | undefined) => {
      if (parentMax === undefined) return requested;
      const remaining = Math.max(0, parentMax - used);
      return requested !== undefined ? Math.min(remaining, requested) : remaining;
    };

    return new BudgetManager({
      budgets: {
        maxIterations: clamp(this.budgets.maxIterations, snap.iterations, childLimits.maxIterations),
        maxToolCalls: clamp(this.budgets.maxToolCalls, snap.toolCalls, childLimits.maxToolCalls),
        maxExecutionTimeSeconds: clamp(
          this.budgets.maxExecutionTimeSeconds,
          snap.elapsedSeconds,
          childLimits.maxExecutionTimeSeconds
        ),
        maxTokens: clamp(this.budgets.maxTokens, snap.totalTokens, childLimits.maxTokens),
        maxFilesChanged: childLimits.maxFilesChanged ?? 0,
        maxCostUsd: clamp(this.budgets.maxCostUsd, snap.estimatedCostUsd, childLimits.maxCostUsd)
      },
      pricing: this.pricing
    });
  }
}
