import type { Tool, ToolMetadata } from "../tools/types";

export interface ScheduledToolItem<TCall = any> {
  index: number;
  toolCall: TCall;
  tool?: Tool;
  toolArgs?: any;
  errorResult?: string;
}

export interface ScheduledToolResult<TCall = any> {
  index: number;
  toolCall: TCall;
  tool?: Tool;
  toolArgs?: any;
  result: string;
}

export function getEffectiveToolMetadata(tool: Tool): ToolMetadata {
  if (tool.metadata) {
    return tool.metadata;
  }
  return {
    effect: tool.isMutating ? "write" : "read",
    concurrency: tool.isMutating ? "serial" : "parallel",
    idempotent: !tool.isMutating
  };
}

/**
 * Executes prepared tool calls with bounded parallelism for read-only/parallel tools
 * and strict serialization for mutating/external tools, while preserving original order.
 */
export async function scheduleToolExecutions<TCall>(
  items: ScheduledToolItem<TCall>[],
  executor: (item: ScheduledToolItem<TCall>) => Promise<string>,
  options: { maxConcurrency?: number; signal?: AbortSignal } = {}
): Promise<ScheduledToolResult<TCall>[]> {
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? 4);
  const results: ScheduledToolResult<TCall>[] = new Array(items.length);

  let i = 0;
  while (i < items.length) {
    if (options.signal?.aborted) {
      for (let k = i; k < items.length; k++) {
        results[k] = {
          index: items[k].index,
          toolCall: items[k].toolCall,
          tool: items[k].tool,
          toolArgs: items[k].toolArgs,
          result: items[k].errorResult ?? "Error: Tool execution cancelled by abort signal."
        };
      }
      break;
    }

    const current = items[i];
    if (current.errorResult !== undefined || !current.tool) {
      results[i] = {
        index: current.index,
        toolCall: current.toolCall,
        tool: current.tool,
        toolArgs: current.toolArgs,
        result: current.errorResult ?? "Error: Tool not available."
      };
      i++;
      continue;
    }

    const meta = getEffectiveToolMetadata(current.tool);
    if (meta.concurrency === "serial") {
      const output = await executor(current);
      results[i] = {
        index: current.index,
        toolCall: current.toolCall,
        tool: current.tool,
        toolArgs: current.toolArgs,
        result: output
      };
      i++;
      continue;
    }

    // Collect contiguous parallelizable items up to maxConcurrency
    const batch: ScheduledToolItem<TCall>[] = [];
    while (i < items.length && batch.length < maxConcurrency) {
      const candidate = items[i];
      if (candidate.errorResult !== undefined || !candidate.tool) {
        break;
      }
      const candidateMeta = getEffectiveToolMetadata(candidate.tool);
      if (candidateMeta.concurrency !== "parallel") {
        break;
      }
      batch.push(candidate);
      i++;
    }

    const batchResults = await Promise.all(
      batch.map(async (item) => ({
        item,
        result: await executor(item)
      }))
    );

    for (const entry of batchResults) {
      results[entry.item.index] = {
        index: entry.item.index,
        toolCall: entry.item.toolCall,
        tool: entry.item.tool,
        toolArgs: entry.item.toolArgs,
        result: entry.result
      };
    }
  }

  return results;
}
