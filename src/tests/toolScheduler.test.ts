import { expect, test, describe } from "bun:test";
import { scheduleToolExecutions } from "../runtime/toolScheduler";
import { Tool } from "../tools/types";

describe("ToolScheduler", () => {
  test("parallelizes read tools, serializes write tools, and preserves original order", async () => {
    const timeline: string[] = [];

    const readToolMock: Tool = {
      name: "mock_read",
      description: "read",
      input_schema: { type: "object", properties: {} },
      isMutating: false,
      metadata: { effect: "read", concurrency: "parallel", idempotent: true },
      async run(args: { id: string; delay: number }) {
        timeline.push(`start:${args.id}`);
        await new Promise((r) => setTimeout(r, args.delay));
        timeline.push(`end:${args.id}`);
        return `read:${args.id}`;
      }
    };

    const writeToolMock: Tool = {
      name: "mock_write",
      description: "write",
      input_schema: { type: "object", properties: {} },
      isMutating: true,
      metadata: { effect: "write", concurrency: "serial", idempotent: false },
      async run(args: { id: string; delay: number }) {
        timeline.push(`start:${args.id}`);
        await new Promise((r) => setTimeout(r, args.delay));
        timeline.push(`end:${args.id}`);
        return `write:${args.id}`;
      }
    };

    const items = [
      { index: 0, toolCall: { id: "0" }, tool: readToolMock, toolArgs: { id: "r1", delay: 30 } },
      { index: 1, toolCall: { id: "1" }, tool: readToolMock, toolArgs: { id: "r2", delay: 10 } },
      { index: 2, toolCall: { id: "2" }, tool: writeToolMock, toolArgs: { id: "w1", delay: 20 } },
      { index: 3, toolCall: { id: "3" }, tool: writeToolMock, toolArgs: { id: "w2", delay: 10 } }
    ];

    const results = await scheduleToolExecutions(items, (item) =>
      item.tool!.run(item.toolArgs) as Promise<string>
    );

    // Order is strictly preserved
    expect(results.map((r) => r.result)).toEqual(["read:r1", "read:r2", "write:w1", "write:w2"]);

    // r2 finished before r1 (proves r1 and r2 ran in parallel)
    expect(timeline.indexOf("end:r2")).toBeLessThan(timeline.indexOf("end:r1"));

    // w1 started only after both reads finished, and w2 started only after w1 finished
    expect(timeline.indexOf("start:w1")).toBeGreaterThan(timeline.indexOf("end:r1"));
    expect(timeline.indexOf("start:w2")).toBeGreaterThan(timeline.indexOf("end:w1"));
  });
});
