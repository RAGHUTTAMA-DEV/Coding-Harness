import type { ApplicationController } from "../services/applicationController";

export type CommandCategory =
  | "Session"
  | "Model and agent"
  | "Workspace"
  | "Tools and execution"
  | "MCP and integrations"
  | "Appearance"
  | "Help and diagnostics";

export interface CommandContext {
  app: ApplicationController;
  args: string[];
  rawArgs: string;
  rawInput: string;
}

export interface CommandDefinition {
  id: string;
  name: string;
  aliases?: string[];
  description: string;
  category: CommandCategory;
  usage?: string;
  shortcut?: string;
  isAvailable?: (app: ApplicationController) => boolean;
  unavailableReason?: (app: ApplicationController) => string | undefined;
  canRunWhileBusy?: boolean;
  requiresConfirmation?: boolean | ((args: string[]) => boolean);
  confirmationMessage?: (args: string[]) => string;
  showInPalette?: boolean;
  execute: (context: CommandContext) => Promise<void>;
}

export interface ParsedSlashCommand {
  commandName: string;
  args: string[];
  rawArgs: string;
  rawInput: string;
}

export type ParseCommandResult =
  | { kind: "not-command" }
  | { kind: "parsed"; command: ParsedSlashCommand }
  | { kind: "error"; error: string; rawInput: string };
