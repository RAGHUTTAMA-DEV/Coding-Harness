import { CommandDefinition } from "../types";

export function createCoreCommands(): CommandDefinition[] {
  return [
    {
      id: "help",
      name: "help",
      aliases: ["h", "?"],
      description: "Open searchable help and keyboard shortcuts",
      category: "Help and diagnostics",
      usage: "/help",
      canRunWhileBusy: true,
      execute: async ({ app }) => {
        app.openOverlay("help");
      }
    },
    {
      id: "new",
      name: "new",
      description: "Start a new conversation session",
      category: "Session",
      usage: "/new",
      shortcut: "Ctrl+X N",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        app.startNewSession();
      }
    },
    {
      id: "sessions",
      name: "sessions",
      aliases: ["session", "resume"],
      description: "Browse and resume persisted sessions",
      category: "Session",
      usage: "/sessions [new|<session-id>]",
      shortcut: "Ctrl+X L",
      canRunWhileBusy: false,
      getArgumentSuggestions: (_app, currentArg) => {
        const q = currentArg.toLowerCase();
        const opts = [
          { value: "new", description: "Start a new session" },
          { value: "browse", description: "Open interactive session browser" }
        ];
        return opts.filter((o) => !q || o.value.includes(q));
      },
      execute: async ({ app, args }) => {
        const sub = args[0]?.trim();
        if (!sub || sub.toLowerCase() === "browse") {
          app.openOverlay("sessions");
          return;
        }
        if (sub.toLowerCase() === "new") {
          app.startNewSession();
          return;
        }
        await app.switchSession(sub);
      }
    },
    {
      id: "models",
      name: "models",
      aliases: ["model"],
      description: "Browse and switch configured models",
      category: "Model and agent",
      usage: "/models [model-name]",
      shortcut: "Ctrl+X M",
      canRunWhileBusy: false,
      getArgumentSuggestions: (app, currentArg) => {
        const q = currentArg.toLowerCase();
        return app.runtime.availableModels
          .filter(
            (m) =>
              !q ||
              m.label.toLowerCase().includes(q) ||
              m.model.toLowerCase().includes(q) ||
              m.provider.toLowerCase().includes(q)
          )
          .map((m) => ({ value: m.id, description: m.label }));
      },
      execute: async ({ app, args }) => {
        const target = args.join(" ").trim();
        if (!target) {
          app.openOverlay("models");
          return;
        }
        const match = app.runtime.availableModels.find(
          (m) =>
            m.id.toLowerCase() === target.toLowerCase() ||
            m.label.toLowerCase() === target.toLowerCase() ||
            m.model.toLowerCase() === target.toLowerCase()
        );
        if (!match) {
          app.openOverlay("models");
          return;
        }
        await app.switchModel(match);
      }
    },
    {
      id: "agents",
      name: "agents",
      aliases: ["agent", "role"],
      description: "Select active agent role (Build or Plan)",
      category: "Model and agent",
      usage: "/agents [build|plan]",
      shortcut: "Ctrl+X A",
      canRunWhileBusy: false,
      getArgumentSuggestions: (app, currentArg) => {
        const q = currentArg.toLowerCase();
        return app.agentService
          .listPrimaryRoles()
          .filter((r) => !q || r.id.includes(q) || r.name.toLowerCase().includes(q))
          .map((r) => ({ value: r.id, description: r.description }));
      },
      execute: async ({ app, args }) => {
        const roleId = args[0]?.trim();
        if (!roleId) {
          app.openOverlay("agents");
          return;
        }
        app.switchAgentRole(roleId);
      }
    },
    {
      id: "mode",
      name: "mode",
      description: "Switch tool execution mode (sequential or parallel)",
      category: "Tools and execution",
      usage: "/mode [sequential|parallel]",
      canRunWhileBusy: false,
      getArgumentSuggestions: (_app, currentArg) => {
        const q = currentArg.toLowerCase();
        return [
          { value: "parallel", description: "Run approved tools concurrently" },
          { value: "sequential", description: "Run tools one at a time" }
        ].filter((o) => !q || o.value.startsWith(q));
      },
      execute: async ({ app, args }) => {
        const arg = args[0]?.toLowerCase();
        if (arg && arg !== "sequential" && arg !== "parallel") {
          app.store.actions.addSystemMessage(
            `Invalid mode "${arg}". Usage: /mode [sequential|parallel]`
          );
          return;
        }
        app.toggleExecutionMode(arg as "sequential" | "parallel" | undefined);
      }
    },
    {
      id: "snapshot",
      name: "snapshot",
      description: "Create, list, diff, or restore workspace snapshots",
      category: "Workspace",
      usage: "/snapshot <create|list|diff|restore> [id|description]",
      canRunWhileBusy: false,
      getArgumentSuggestions: (_app, currentArg, argsSoFar) => {
        if (argsSoFar.length === 0) {
          const q = currentArg.toLowerCase();
          return [
            { value: "list", description: "List saved snapshots" },
            { value: "create", description: "Create a new workspace snapshot" },
            { value: "diff", description: "Show diff against a snapshot" },
            { value: "restore", description: "Restore workspace to a snapshot" }
          ].filter((o) => !q || o.value.startsWith(q));
        }
        return [];
      },
      requiresConfirmation: (args) => args[0]?.toLowerCase() === "restore",
      confirmationMessage: (args) =>
        `Restore workspace to snapshot "${args[1] || ""}"? Uncommitted changes may be overwritten.`,
      execute: async ({ app, args }) => {
        const sub = (args[0] || "list").toLowerCase();
        const manager = app.runtime.agent.getSnapshotManager();

        if (sub === "create") {
          const desc = args.slice(1).join(" ") || "Manual TUI snapshot";
          const meta = await app.runtime.agent.createSnapshot(desc);
          app.store.actions.addSystemMessage(
            `Created snapshot ${meta.id} (${meta.description})`
          );
          return;
        }

        if (sub === "list") {
          const list = await manager.listSnapshots();
          if (list.length === 0) {
            app.store.actions.addSystemMessage("No snapshots found for this workspace.");
            return;
          }
          const summary = list
            .slice(0, 10)
            .map((s) => `- ${s.id} | ${s.timestamp} | ${s.description}`)
            .join("\n");
          app.store.actions.addSystemMessage(`Snapshots (${list.length}):\n${summary}`);
          return;
        }

        if (sub === "diff") {
          const id = args[1];
          if (!id) {
            app.store.actions.addSystemMessage("Usage: /snapshot diff <snapshot-id>");
            return;
          }
          const diff = await manager.diff(id);
          const diffBody = diff.rawDiff || diff.summary;
          app.store.actions.addSystemMessage(
            diffBody ? `Diff for ${id}:\n${diffBody.slice(0, 1500)}` : `No differences for ${id}.`
          );
          return;
        }

        if (sub === "restore") {
          const id = args[1];
          if (!id) {
            app.store.actions.addSystemMessage("Usage: /snapshot restore <snapshot-id>");
            return;
          }
          const res = await manager.restoreSnapshot(id);
          app.store.actions.addSystemMessage(
            res.success
              ? `Restored snapshot ${id}.`
              : `Failed to restore snapshot ${id}: ${res.error || "unknown error"}`
          );
          return;
        }

        app.store.actions.addSystemMessage(
          "Usage: /snapshot <create|list|diff|restore> [id|description]"
        );
      }
    },
    {
      id: "checkpoint",
      name: "checkpoint",
      description: "Create, list, or restore conversation-aware checkpoints",
      category: "Workspace",
      usage: "/checkpoint <create|list|restore> [id|description]",
      canRunWhileBusy: false,
      getArgumentSuggestions: (_app, currentArg, argsSoFar) => {
        if (argsSoFar.length === 0) {
          const q = currentArg.toLowerCase();
          return [
            { value: "list", description: "List saved checkpoints" },
            { value: "create", description: "Create a conversation checkpoint" },
            { value: "restore", description: "Restore conversation and workspace" }
          ].filter((o) => !q || o.value.startsWith(q));
        }
        return [];
      },
      requiresConfirmation: (args) => args[0]?.toLowerCase() === "restore",
      confirmationMessage: (args) =>
        `Restore conversation and workspace to checkpoint "${args[1] || ""}"?`,
      execute: async ({ app, args }) => {
        const sub = (args[0] || "list").toLowerCase();
        const manager = app.runtime.agent.getSnapshotManager();

        if (sub === "create") {
          const desc = args.slice(1).join(" ") || "Manual TUI checkpoint";
          const meta = await app.runtime.agent.createCheckpoint("manual", desc);
          app.store.actions.addSystemMessage(
            `Created checkpoint ${meta.id} (${meta.description})`
          );
          return;
        }

        if (sub === "list") {
          const list = await manager.listCheckpoints();
          if (list.length === 0) {
            app.store.actions.addSystemMessage("No checkpoints found for this workspace.");
            return;
          }
          const summary = list
            .slice(0, 10)
            .map((c) => `- ${c.id} | ${c.timestamp} | ${c.description}`)
            .join("\n");
          app.store.actions.addSystemMessage(`Checkpoints (${list.length}):\n${summary}`);
          return;
        }

        if (sub === "restore") {
          const id = args[1];
          if (!id) {
            app.store.actions.addSystemMessage("Usage: /checkpoint restore <checkpoint-id>");
            return;
          }
          const res = await app.runtime.agent.restoreCheckpoint(id);
          const restoredMsgs = (res.checkpoint.conversationState?.messages || [])
            .filter((m) => m.role === "user" || m.role === "assistant")
            .map((m, idx) => ({
              id: `ckpt_${idx}_${Date.now()}`,
              role: m.role === "user" ? ("user" as const) : ("assistant" as const),
              content: m.content || "",
              timestamp: new Date().toISOString()
            }));
          app.store.actions.setSession(app.store.state.activeSessionId, restoredMsgs);
          app.store.actions.addSystemMessage(
            `Restored checkpoint ${id} (${res.checkpoint.description}).`
          );
          return;
        }

        app.store.actions.addSystemMessage(
          "Usage: /checkpoint <create|list|restore> [id|description]"
        );
      }
    },
    {
      id: "details",
      name: "details",
      description: "Toggle expanded tool arguments and output details",
      category: "Tools and execution",
      usage: "/details",
      canRunWhileBusy: true,
      execute: async ({ app }) => {
        app.store.actions.toggleToolDetails();
        const next = app.store.state.showToolDetails;
        app.store.actions.addSystemMessage(
          `Tool details ${next ? "expanded" : "collapsed"}.`
        );
      }
    },
    {
      id: "cd",
      name: "cd",
      aliases: ["cwd", "project"],
      description: "Change active workspace directory (or show current)",
      category: "Workspace",
      usage: "/cd [path]",
      canRunWhileBusy: false,
      getArgumentSuggestions: (app, currentArg) => {
        return app.workspaceService
          .searchDirectories(currentArg, 25)
          .map((dir) => ({ value: dir, drillable: true }));
      },
      execute: async ({ app, args }) => {
        app.changeDirectory(args.join(" "));
      }
    },
    {
      id: "diff",
      name: "diff",
      description: "Open current workspace git diff viewer",
      category: "Workspace",
      usage: "/diff",
      canRunWhileBusy: true,
      execute: async ({ app }) => {
        app.openOverlay("diff");
      }
    },
    {
      id: "editor",
      name: "editor",
      description: "Edit current draft in $VISUAL or $EDITOR",
      category: "Tools and execution",
      usage: "/editor",
      shortcut: "Ctrl+X E",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        app.openInExternalEditor();
      }
    },
    {
      id: "mcp",
      name: "mcp",
      description: "Inspect and manage configured MCP servers",
      category: "MCP and integrations",
      usage: "/mcp",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        app.openOverlay("mcp");
      }
    },
    {
      id: "theme",
      name: "theme",
      description: "Switch between dark and light themes",
      category: "Appearance",
      usage: "/theme [dark|light]",
      shortcut: "Ctrl+X T",
      canRunWhileBusy: true,
      getArgumentSuggestions: (_app, currentArg) => {
        const q = currentArg.toLowerCase();
        return [
          { value: "dark", description: "Default dark theme" },
          { value: "light", description: "Light theme" }
        ].filter((o) => !q || o.value.startsWith(q));
      },
      execute: async ({ app, args }) => {
        const target = args[0]?.toLowerCase();
        if (target === "dark" || target === "light") {
          app.setTheme(target);
          return;
        }
        app.openOverlay("theme");
      }
    },
    {
      id: "compact",
      name: "compact",
      description: "Compact session conversation context",
      category: "Session",
      usage: "/compact",
      shortcut: "Ctrl+X C",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        const summary = await app.runtime.agent.compactContext();
        app.store.actions.addSystemMessage(
          summary ? `Context compacted: ${summary}` : "Context is already within threshold."
        );
      }
    },
    {
      id: "clear",
      name: "clear",
      description: "Clear visible conversation view (keeps saved session on disk)",
      category: "Session",
      usage: "/clear",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        app.store.actions.clearVisibleMessages();
        app.store.actions.addSystemMessage(
          "Cleared visible conversation view. Persisted session history on disk is unchanged (use /new for a new session)."
        );
      }
    },
    {
      id: "export",
      name: "export",
      description: "Export current transcript to Markdown",
      category: "Session",
      usage: "/export [relative-path.md]",
      canRunWhileBusy: true,
      execute: async ({ app, args }) => {
        await app.exportTranscript(args[0]);
      }
    },
    {
      id: "tab",
      name: "tab",
      description: "Manage session tabs (new, next, prev, close, reopen)",
      category: "Session",
      usage: "/tab <new|next|prev|close|reopen>",
      canRunWhileBusy: false,
      getArgumentSuggestions: (_app, currentArg) => {
        const q = currentArg.toLowerCase();
        return [
          { value: "new", description: "Open a new session tab" },
          { value: "next", description: "Switch to next tab" },
          { value: "prev", description: "Switch to previous tab" },
          { value: "close", description: "Close current tab" },
          { value: "reopen", description: "Reopen last closed tab" }
        ].filter((o) => !q || o.value.startsWith(q));
      },
      execute: async ({ app, args }) => {
        const sub = (args[0] || "new").toLowerCase();
        if (sub === "new") {
          app.createTab();
          return;
        }
        if (sub === "next") {
          app.switchAdjacentTab("next");
          return;
        }
        if (sub === "prev") {
          app.switchAdjacentTab("prev");
          return;
        }
        if (sub === "close") {
          app.closeCurrentTab();
          return;
        }
        if (sub === "reopen") {
          app.reopenLastClosedTab();
          return;
        }
        app.store.actions.addSystemMessage(
          "Usage: /tab <new|next|prev|close|reopen>"
        );
      }
    },
    {
      id: "sidebar",
      name: "sidebar",
      description: "Toggle contextual sidebar on wide terminals",
      category: "Appearance",
      usage: "/sidebar",
      canRunWhileBusy: true,
      execute: async ({ app }) => {
        app.store.actions.toggleSidebar();
      }
    },
    {
      id: "btw",
      name: "btw",
      description: "Ask a side question without appending it to session history",
      category: "Session",
      usage: "/btw <question>",
      canRunWhileBusy: false,
      execute: async ({ app, rawArgs }) => {
        await app.askSideQuestion(rawArgs);
      }
    },
    {
      id: "debug",
      name: "debug",
      description: "Show sanitized runtime and terminal diagnostics",
      category: "Help and diagnostics",
      usage: "/debug",
      canRunWhileBusy: true,
      execute: async ({ app }) => {
        app.openOverlay("debug");
      }
    },
    {
      id: "status",
      name: "status",
      description: "Show runtime, model, workspace, and session status",
      category: "Help and diagnostics",
      usage: "/status",
      canRunWhileBusy: true,
      execute: async ({ app }) => {
        app.openOverlay("status");
      }
    },
    {
      id: "exit",
      name: "exit",
      aliases: ["quit", "q"],
      description: "Exit Coding-Harness cleanly",
      category: "Session",
      usage: "/exit",
      shortcut: "Ctrl+X Q",
      canRunWhileBusy: true,
      execute: async ({ app }) => {
        app.exit();
      }
    }
  ];
}
