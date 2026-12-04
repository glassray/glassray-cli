#!/usr/bin/env node
/**
 * `glassray` — the CLI entry point. Locates the command word + global
 * flags with a lenient first pass (globals may sit anywhere), builds the shared
 * `Context`, and dispatches. stdout = data (JSON / cards); stderr = status.
 * Exit codes: 0 ok · 1 handled failure · 2 the Glassray API was unreachable.
 */
import { parseArgs } from "node:util";
import { buildContext, GLOBAL_OPTIONS } from "./lib/context.js";
import { CliError, EXIT } from "./lib/errors.js";
import { errorLine, hint, setJsonMode, VERSION } from "./lib/ui.js";
import { showLanding } from "./commands/help.js";
import { cmdLogin } from "./commands/login.js";
import { cmdLogout } from "./commands/logout.js";
import { cmdMcp } from "./commands/mcp.js";
import { cmdSetup } from "./commands/setup.js";
import { cmdToken } from "./commands/token.js";
import { cmdWhoami } from "./commands/whoami.js";
import { nodeTooOld } from "./lib/requirements.js";
import { retiredMessage } from "./lib/retired.js";
import type { Context } from "./lib/context.js";

// A consumer closing the pipe (`| head`, `| jq -e`) is a normal end of output.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err?.code === "EPIPE") process.exit(0);
  throw err;
});

/** A command handler: takes the resolved context + the args after the command word. */
type Handler = (ctx: Context, args: string[]) => Promise<void>;

/** Dispatch table: every command the CLI has. */
const HANDLERS: Record<string, Handler> = {
  setup: cmdSetup,
  login: cmdLogin,
  logout: cmdLogout,
  whoami: cmdWhoami,
  token: cmdToken,
  mcp: cmdMcp,
};

/** All global flags as CLI tokens, derived from GLOBAL_OPTIONS (one source of truth). */
const GLOBAL_FLAGS = new Set(Object.keys(GLOBAL_OPTIONS).map((k) => `--${k}`));

/** Value-taking global flags — used to skip their values when locating the command word. */
const VALUE_GLOBALS = new Set(
  Object.entries(GLOBAL_OPTIONS)
    .filter(([, opt]) => opt.type === "string")
    .map(([k]) => `--${k}`),
);

/**
 * Drop the global flags already folded into `ctx` from a command's args, so a
 * global placed before a subcommand's verb (`connect --json otlp`) isn't read as
 * the verb. Command-specific flags are left untouched.
 */
const stripGlobalFlags = (args: string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    const name = arg.startsWith("--") ? (arg.split("=")[0] ?? arg) : arg;
    if (GLOBAL_FLAGS.has(name)) {
      if (VALUE_GLOBALS.has(name) && !arg.includes("=")) i += 1; // skip a separate-token value
      continue;
    }
    out.push(arg);
  }
  return out;
};

/** Locate the command word: the first token that isn't a flag or a value-flag's value. */
const findCommandIndex = (argv: string[]): number => {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (VALUE_GLOBALS.has(arg)) {
      i += 1; // skip the flag's value
      continue;
    }
    if (arg.startsWith("-")) continue; // boolean flag or --flag=value
    return i;
  }
  return -1;
};

/** Run the CLI. Resolves normally on success; throws `CliError` on a handled failure. */
const main = async (): Promise<void> => {
  const argv = process.argv.slice(2);

  // Said before anything runs: an older Node fails later, in ways that do not name the cause.
  const oldNode = nodeTooOld();
  if (oldNode)
    throw new CliError(
      `Node here is ${oldNode.found}, and the Glassray CLI needs 20.6 or newer. Update Node (https://nodejs.org), then run this again.`,
    );

  // Lenient first pass: find the command + read the global flags (tolerate the rest).
  const probe = parseArgs({
    args: argv,
    options: { ...GLOBAL_OPTIONS, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "V" } },
    allowPositionals: true,
    strict: false,
  });

  if (probe.values.version === true) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const commandIndex = findCommandIndex(argv);
  const command = commandIndex >= 0 ? argv[commandIndex] : undefined;

  // Bare command, the `help` word, and `--help`/-h anywhere → the landing screen
  // (the CLI's global help). Keeps `glassray <cmd> --help` from erroring.
  if (command === undefined || command === "help" || probe.values.help === true) {
    showLanding();
    return;
  }

  setJsonMode(probe.values.json === true);
  const ctx = buildContext(probe.values);
  const rest = stripGlobalFlags(argv.slice(commandIndex + 1));

  // Own keys only: `glassray toString` must not resolve to Object.prototype.toString.
  const handler = Object.hasOwn(HANDLERS, command) ? HANDLERS[command] : undefined;
  if (!handler) {
    // A command this CLI used to have: say it is retired and what to use, and fail.
    const retired = retiredMessage(command);
    if (retired) throw new CliError(retired);
    throw new CliError(`unknown command "${command}" — run \`glassray --help\``);
  }
  await handler(ctx, rest);
};

main().then(
  () => {
    // Success — let the event loop drain (detached update-check child is unref'd).
  },
  (err: unknown) => {
    if (err instanceof CliError) {
      errorLine(err.message);
      if (err.hint) hint(err.hint);
      process.exitCode = err.exitCode;
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    errorLine(message);
    if (process.argv.includes("--debug") && err instanceof Error && err.stack) {
      process.stderr.write(`${err.stack}\n`);
    }
    process.exitCode = EXIT.FAILURE;
  },
);
