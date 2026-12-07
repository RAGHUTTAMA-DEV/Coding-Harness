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
      usage: "/sessions",
      shortcut: "Ctrl+X L",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        app.openOverlay("sessions");
      }
    },
    {
      id: "models",
      name: "models",
      aliases: ["model"],
      description: "Browse and switch configured models",
      category: "Model and agent",
      usage: "/models",
      shortcut: "Ctrl+X M",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        app.openOverlay("models");
      }
    },
    {
      id: "agents",
      name: "agents",
      aliases: ["agent", "role"],
      description: "Select active agent role (Build or Plan)",
      category: "Model and agent",
      usage: "/agents",
      shortcut: "Ctrl+X A",
      canRunWhileBusy: false,
      execute: async ({ app }) => {
        app.openOverlay("agents");
      }
    },
    {
      id: "mode",
      name: "mode",
      description: "Switch tool execution mode (sequential or parallel)",
      category: "Tools and execution",
      usage: "/mode [sequential|parallel]",
      canRunWhileBusy: false,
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
