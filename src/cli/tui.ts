import "@opentui/solid/preload";
import * as fs from "fs";
import * as path from "path";
import { createCliRenderer } from "@opentui/core";
import { render } from "@opentui/solid";
import { createComponent } from "solid-js";
import { bootstrapInteractiveRuntime } from "../cli/bootstrap";
import { tools } from "../tools";
import { App } from "../tui/app/App";
import { TerminalLifecycle } from "../tui/app/lifecycle";
import { ApplicationController } from "../tui/services/applicationController";
import { loadUserSettings } from "../tui/services/settingsService";
import { createAppStore } from "../tui/state/appStore";

export function parseTuiArgs(argv: string[]): { cwd?: string } {
  let cwd: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if ((argv[i] === "--cwd" || argv[i] === "-C") && i + 1 < argv.length) {
      cwd = argv[i + 1];
      i++;
    } else if (!argv[i].startsWith("-") && !cwd) {
      cwd = argv[i];
    }
  }
  return { cwd };
}

export async function launchTui(argv: string[] = process.argv.slice(2)): Promise<void> {
  const lifecycle = new TerminalLifecycle();
  const parsedArgs = parseTuiArgs(argv);
  const targetCwd = parsedArgs.cwd ? path.resolve(parsedArgs.cwd) : process.cwd();
  if (!fs.existsSync(targetCwd) || !fs.statSync(targetCwd).isDirectory()) {
    process.stderr.write(`Target directory does not exist: ${targetCwd}\n`);
    process.exit(1);
  }

  const cleanupAndExit = (code: number = 0, error?: unknown) => {
    lifecycle.restore();
    if (error !== undefined) {
      const message = error instanceof Error ? error.stack || error.message : String(error);
      process.stderr.write(`\nCoding-Harness TUI error:\n${message}\n`);
    }
    process.exit(code);
  };

  const onSigInt = () => cleanupAndExit(0);
  const onSigTerm = () => cleanupAndExit(0);
  const onUncaughtException = (err: Error) => cleanupAndExit(1, err);
  const onUnhandledRejection = (reason: unknown) => cleanupAndExit(1, reason);

  process.once("SIGINT", onSigInt);
  process.once("SIGTERM", onSigTerm);
  process.once("uncaughtException", onUncaughtException);
  process.once("unhandledRejection", onUnhandledRejection);

  try {
    const runtime = await bootstrapInteractiveRuntime({
      cwd: targetCwd,
      silent: true,
      connectMcp: true
    });

    const settings = loadUserSettings();
    const store = createAppStore({
      activeSessionId: runtime.sessionId,
      activeWorkspace: runtime.cwd,
      activeModel: runtime.activeModel.label,
      activeAgentRole: "Build",
      executionMode: runtime.agent.getToolExecutionMode(),
      toolCount: tools.length,
      tokenLimit: runtime.agent.getTokenThreshold(),
      theme: settings.theme
    });
    if (settings.showToolDetails) {
      store.actions.toggleToolDetails();
    }

    const controller = new ApplicationController(runtime, store, () => cleanupAndExit(0));

    const renderer = await createCliRenderer({
      exitOnCtrlC: false,
      screenMode: "alternate-screen",
      useMouse: true
    });

    lifecycle.attachRenderer(renderer);

    await render(() => createComponent(App, { controller }), renderer);
  } catch (err) {
    cleanupAndExit(1, err);
  }
}

if (import.meta.main) {
  void launchTui();
}
