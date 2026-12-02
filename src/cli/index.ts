#!/usr/bin/env bun
import { startRepl } from "./repl";

const args = process.argv.slice(2);
const first = args[0]?.toLowerCase();

const HEADLESS_SUBCOMMANDS = new Set([
  "run",
  "status",
  "pause",
  "resume",
  "cancel",
  "--json",
  "--help",
  "-h"
]);

if (first && (HEADLESS_SUBCOMMANDS.has(first) || args.includes("--json"))) {
  await import("./headless");
} else {
  await startRepl(args);
}
