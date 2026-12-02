import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Agent } from "../agent";
import { ChatModelClient } from "../client";

describe("Concurrent workspace isolation", () => {
  let wsA: string;
  let wsB: string;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    wsA = fs.mkdtempSync(path.join(os.tmpdir(), "harness-conc-a-"));
    wsB = fs.mkdtempSync(path.join(os.tmpdir(), "harness-conc-b-"));
    fs.writeFileSync(path.join(wsA, "secret.txt"), "WORKSPACE_A_ONLY", "utf-8");
    fs.writeFileSync(path.join(wsB, "secret.txt"), "WORKSPACE_B_ONLY", "utf-8");
  });

  afterEach(() => {
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  });

  test("two concurrent agents in separate workspaces have zero cross-read, cross-write, or process.cwd mutation", async () => {
    const createScriptedClient = (tag: string, delayMs: number): ChatModelClient => {
      let step = 0;
      return {
        async chatStream(messages) {
          await new Promise((r) => setTimeout(r, delayMs));
          step++;
          if (step === 1) {
            return {
              role: "assistant",
              content: "Read local secret.txt",
              tool_calls: [{ id: `${tag}_r`, function: { name: "read_file", arguments: { path: "secret.txt" } } }]
            };
          }
          if (step === 2) {
            return {
              role: "assistant",
              content: "Write output.txt",
              tool_calls: [
                {
                  id: `${tag}_w`,
                  function: {
                    name: "write_file",
                    arguments: { path: "output.txt", content: `written_by_${tag}` }
                  }
                }
              ]
            };
          }
          const readToolMsg = messages.find((m) => m.role === "tool" && m.name === "read_file");
          return {
            role: "assistant",
            content: `Saw:${readToolMsg?.content || ""}`
          };
        }
      };
    };

    const agentA = new Agent({
      client: createScriptedClient("A", 15),
      cwd: wsA,
      headless: true,
      autoConfirm: true,
      enableVerification: false
    });

    const agentB = new Agent({
      client: createScriptedClient("B", 5),
      cwd: wsB,
      headless: true,
      autoConfirm: true,
      enableVerification: false
    });

    const [resA, resB] = await Promise.all([agentA.run("go A"), agentB.run("go B")]);

    expect(process.cwd()).toBe(originalCwd);
    expect(resA).toContain("WORKSPACE_A_ONLY");
    expect(resA).not.toContain("WORKSPACE_B_ONLY");
    expect(resB).toContain("WORKSPACE_B_ONLY");
    expect(resB).not.toContain("WORKSPACE_A_ONLY");

    expect(fs.readFileSync(path.join(wsA, "output.txt"), "utf-8")).toBe("written_by_A");
    expect(fs.readFileSync(path.join(wsB, "output.txt"), "utf-8")).toBe("written_by_B");
    expect(agentA.getFilesChanged()).toEqual(["output.txt"]);
    expect(agentB.getFilesChanged()).toEqual(["output.txt"]);
  });

  test("Agent.setCwd() switches workspace directory without mutating process.cwd()", async () => {
    const agent = new Agent({
      client: {
        async chatStream() {
          return { role: "assistant", content: "ok" };
        }
      },
      cwd: wsA,
      headless: true,
      enableVerification: false
    });

    expect(agent.getCwd()).toBe(path.resolve(wsA));
    const switched = agent.setCwd(wsB);
    expect(switched).toBe(path.resolve(wsB));
    expect(agent.getCwd()).toBe(path.resolve(wsB));
    expect(process.cwd()).toBe(originalCwd);
  });
});
