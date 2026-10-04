import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { SkillManager } from "../skills";
import { MentionResolver } from "../context/mentionResolver";
import { Agent } from "../agent";
import { ChatModelClient } from "../client";

describe("Context Mentions (@file, @dir, @skill) & Skills Subsystem", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-context-test-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  // ─────────────────────────────────────────────────────────────
  // 1. SkillManager Tests
  // ─────────────────────────────────────────────────────────────
  describe("SkillManager", () => {
    test("loads builtin skills by default", () => {
      const manager = new SkillManager(tempDir);
      const skills = manager.listSkills();

      expect(skills.length).toBeGreaterThanOrEqual(5);
      expect(skills.some((s) => s.name === "code-reviewer")).toBe(true);
      expect(skills.some((s) => s.name === "tdd-expert")).toBe(true);
      expect(skills.some((s) => s.name === "architect")).toBe(true);
    });

    test("creates, activates, deactivates, and deletes custom workspace skills", () => {
      const manager = new SkillManager(tempDir);

      const created = manager.createSkill(
        "graphql-expert",
        "Guidelines for GraphQL schema and resolvers",
        "Always use DataLoader to prevent N+1 queries. Define strict input types."
      );

      expect(created.name).toBe("graphql-expert");
      expect(fs.existsSync(created.path!)).toBe(true);

      // Verify list includes new skill
      const list = manager.listSkills();
      expect(list.some((s) => s.name === "graphql-expert")).toBe(true);

      // Verify activation
      expect(manager.isSkillActive("graphql-expert")).toBe(false);
      manager.activateSkill("graphql-expert");
      expect(manager.isSkillActive("graphql-expert")).toBe(true);

      // Verify prompt formatting
      const prompt = manager.formatActiveSkillsPrompt();
      expect(prompt).toContain("graphql-expert");
      expect(prompt).toContain("Always use DataLoader");

      // Verify deactivation
      manager.deactivateSkill("graphql-expert");
      expect(manager.isSkillActive("graphql-expert")).toBe(false);
      expect(manager.formatActiveSkillsPrompt()).toBe("");

      // Verify deletion
      const deleted = manager.deleteSkill("graphql-expert");
      expect(deleted).toBe(true);
      expect(manager.getSkill("graphql-expert")).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. MentionResolver Tests (@file, @dir, @skill)
  // ─────────────────────────────────────────────────────────────
  describe("MentionResolver", () => {
    test("resolves @file and direct @<filepath> into content block", () => {
      const testFilePath = path.join(tempDir, "config.json");
      fs.writeFileSync(testFilePath, JSON.stringify({ port: 8080, host: "localhost" }, null, 2));

      const resolver = new MentionResolver(tempDir);

      // Test with direct @filepath
      const res1 = resolver.resolve("Check @config.json settings");
      expect(res1.hasMentions).toBe(true);
      expect(res1.mentions.length).toBe(1);
      expect(res1.mentions[0].type).toBe("file");
      expect(res1.mentions[0].name).toBe("config.json");
      expect(res1.augmentedPrompt).toContain("### File Context: `config.json`");
      expect(res1.augmentedPrompt).toContain('"port": 8080');

      // Test with explicit @file config.json
      const res2 = resolver.resolve("Please review @file config.json please");
      expect(res2.hasMentions).toBe(true);
      expect(res2.mentions[0].name).toBe("config.json");
    });

    test("resolves @dir into directory tree", () => {
      const subDir = path.join(tempDir, "src", "controllers");
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(path.join(subDir, "user.ts"), "export const user = {};");
      fs.writeFileSync(path.join(subDir, "auth.ts"), "export const auth = {};");

      const resolver = new MentionResolver(tempDir);

      const res = resolver.resolve("Inspect @dir src for structure");
      expect(res.hasMentions).toBe(true);
      expect(res.mentions.length).toBe(1);
      expect(res.mentions[0].type).toBe("dir");
      expect(res.augmentedPrompt).toContain("### Directory Structure:");
      expect(res.augmentedPrompt).toContain("controllers/");
      expect(res.augmentedPrompt).toContain("user.ts");
    });

    test("resolves @skill into skill instructions", () => {
      const manager = new SkillManager(tempDir);
      manager.createSkill(
        "sql-master",
        "Expert SQL query optimization",
        "Enforce indexing on foreign keys and prevent full table scans."
      );

      const resolver = new MentionResolver(tempDir, manager);

      const res = resolver.resolve("Write migration with @skill:sql-master");
      expect(res.hasMentions).toBe(true);
      expect(res.mentions[0].type).toBe("skill");
      expect(res.mentions[0].name).toBe("sql-master");
      expect(res.augmentedPrompt).toContain("Enforce indexing on foreign keys");
    });

    test("provides autocomplete suggestions for @ mentions", () => {
      fs.writeFileSync(path.join(tempDir, "server.ts"), "console.log('hi');");
      fs.writeFileSync(path.join(tempDir, "setup.ts"), "console.log('setup');");
      const sub = path.join(tempDir, "scripts");
      fs.mkdirSync(sub);
      fs.writeFileSync(path.join(sub, "deploy.sh"), "echo deploy");

      const resolver = new MentionResolver(tempDir);

      // Query "@se"
      const comp1 = resolver.getCompletions("Inspect @se");
      expect(comp1.completions).toContain("@server.ts");
      expect(comp1.completions).toContain("@setup.ts");

      // Query "@dir:sc"
      const comp2 = resolver.getCompletions("Look at @dir:sc");
      expect(comp2.completions).toContain("@dir:scripts");

      // Query base "@"
      const comp3 = resolver.getCompletions("What is in @");
      expect(comp3.completions).toContain("@file");
      expect(comp3.completions).toContain("@dir");
      expect(comp3.completions).toContain("@skill");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Agent Integration
  // ─────────────────────────────────────────────────────────────
  describe("Agent Skills Integration", () => {
    test("injects active skills into agent's system prompt", () => {
      const mockClient: ChatModelClient = {
        chat: async () => ({ role: "assistant", content: "ok" }),
        chatStream: async () => ({ role: "assistant", content: "ok" })
      };

      const skillManager = new SkillManager(tempDir);
      skillManager.activateSkill("tdd-expert");

      const agent = new Agent({
        client: mockClient,
        cwd: tempDir,
        headless: true,
        skillManager
      });

      const systemPrompt = agent.buildDefaultSystemPrompt();
      expect(systemPrompt).toContain("ACTIVE HARNESS SKILLS");
      expect(systemPrompt).toContain("Test-Driven Development (TDD)");
      expect(systemPrompt).toContain("RED: Before modifying application code");

      // Deactivate skill and refresh
      skillManager.deactivateSkill("tdd-expert");
      agent.refreshToolsAndSystemPrompt();
      const updatedPrompt = agent.buildDefaultSystemPrompt();
      expect(updatedPrompt).not.toContain("Test-Driven Development (TDD)");
    });
  });
});
