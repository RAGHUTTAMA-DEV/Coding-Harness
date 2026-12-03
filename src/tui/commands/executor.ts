import type { ApplicationController } from "../services/applicationController";
import { parseSlashCommand } from "./parser";
import { CommandRegistry } from "./registry";
import { CommandDefinition } from "./types";

export interface CommandExecutionResult {
  handled: boolean;
  executed: boolean;
  error?: string;
}

export class CommandExecutor {
  constructor(private readonly registry: CommandRegistry) {}

  public async tryExecuteInput(
    app: ApplicationController,
    rawInput: string
  ): Promise<CommandExecutionResult> {
    const parsed = parseSlashCommand(rawInput);
    if (parsed.kind === "not-command") {
      return { handled: false, executed: false };
    }

    if (parsed.kind === "error") {
      app.store.actions.addSystemMessage(`Command syntax error: ${parsed.error}`);
      return { handled: true, executed: false, error: parsed.error };
    }

    const { commandName, args, rawArgs } = parsed.command;
    const def = this.registry.resolve(commandName);
    if (!def) {
      const closest = this.registry
        .getClosestMatches(commandName, 3)
        .map((c) => `/${c.name}`)
        .join(", ");
      const message = closest
        ? `Unknown command "/${commandName}". Closest commands: ${closest}`
        : `Unknown command "/${commandName}". Type /help to see available commands.`;
      app.store.actions.addSystemMessage(message);
      return { handled: true, executed: false, error: message };
    }

    return await this.executeDefinition(app, def, args, rawArgs, rawInput);
  }

  public async executeDefinition(
    app: ApplicationController,
    def: CommandDefinition,
    args: string[] = [],
    rawArgs: string = "",
    rawInput: string = `/${def.name}`
  ): Promise<CommandExecutionResult> {
    if (app.agentAdapter.isRunning() && !def.canRunWhileBusy) {
      const msg = `Cannot run /${def.name} while the agent is active. Interrupt the run first (Esc).`;
      app.store.actions.addSystemMessage(msg);
      return { handled: true, executed: false, error: msg };
    }

    if (def.isAvailable && !def.isAvailable(app)) {
      const reason =
        def.unavailableReason?.(app) || `/${def.name} is currently unavailable.`;
      app.store.actions.addSystemMessage(reason);
      return { handled: true, executed: false, error: reason };
    }

    const needsConfirm =
      typeof def.requiresConfirmation === "function"
        ? def.requiresConfirmation(args)
        : Boolean(def.requiresConfirmation);

    if (needsConfirm) {
      const confirmMsg =
        def.confirmationMessage?.(args) ||
        `Confirm executing /${def.name}${args.length ? " " + args.join(" ") : ""}?`;
      const confirmed = await app.requestConfirmation({
        title: `Confirm /${def.name}`,
        message: confirmMsg,
        confirmLabel: "Confirm",
        cancelLabel: "Cancel"
      });
      if (!confirmed) {
        app.store.actions.addSystemMessage(`Cancelled /${def.name}.`);
        return { handled: true, executed: false };
      }
    }

    try {
      await def.execute({ app, args, rawArgs, rawInput });
      return { handled: true, executed: true };
    } catch (err: any) {
      const msg = `Command /${def.name} failed: ${err?.message || String(err)}`;
      app.store.actions.addSystemMessage(msg);
      return { handled: true, executed: false, error: msg };
    }
  }
}
