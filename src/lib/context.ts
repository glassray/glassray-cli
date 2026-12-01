/**
 * Shared argument-parsing scaffolding. Global flags (`--json`, `--endpoint`,
 * `--debug`, `--no-telemetry`, `--api-key`) may appear anywhere, so
 * each command folds `GLOBAL_OPTIONS` into its own `parseArgs` options and reads
 * the resolved `Context` for the cross-cutting settings.
 */
import { parseArgs, type ParseArgsConfig } from "node:util";
import { resolveEndpoint } from "./config.js";
import { CliError } from "./errors.js";

/** parseArgs option definitions for the flags every command accepts. */
export const GLOBAL_OPTIONS = {
  json: { type: "boolean" },
  endpoint: { type: "string" },
  debug: { type: "boolean" },
  // Accepted and ignored: the CLI sends no telemetry, but old scripts pass the flag.
  "no-telemetry": { type: "boolean" },
  // Accepted and ignored: the local server it pointed at is gone. Kept so that
  // `glassray --port 5900 start` still reaches the "retired" message for `start`.
  port: { type: "string" },
  "api-key": { type: "string" },
} as const satisfies ParseArgsConfig["options"];

/** Cross-cutting settings resolved once from the global flags + environment. */
export interface Context {
  /** Resolved Glassray base URL. */
  endpoint: string;
  /** Whether `--json` machine output is requested. */
  json: boolean;
  /** Whether `--debug` (stack traces, verbose) is on. */
  debug: boolean;
  /** An explicit `--api-key` override — wins over the `GLASSRAY_TOKEN` env var and the stored key. */
  apiKeyOverride: string | undefined;
}

/** Values shape produced by a global parse. */
type GlobalValues = Partial<Record<keyof typeof GLOBAL_OPTIONS, string | boolean>>;

/** Build the cross-cutting `Context` from parsed global flag values. */
export const buildContext = (values: GlobalValues): Context => ({
  endpoint: resolveEndpoint(typeof values.endpoint === "string" ? values.endpoint : undefined),
  json: values.json === true,
  debug: values.debug === true,
  apiKeyOverride: typeof values["api-key"] === "string" ? values["api-key"] : undefined,
});

/** Strictly parse one command's args (global flags merged in); a bad flag becomes a `CliError`. */
export const parseCommand = (
  args: string[],
  options: ParseArgsConfig["options"] = {},
): { values: Record<string, string | boolean | (string | boolean)[]>; positionals: string[] } => {
  try {
    const parsed = parseArgs({
      args,
      options: { ...GLOBAL_OPTIONS, ...options },
      allowPositionals: true,
    });
    return {
      values: parsed.values as Record<string, string | boolean | (string | boolean)[]>,
      positionals: parsed.positionals,
    };
  } catch (err) {
    throw new CliError(err instanceof Error ? err.message : String(err));
  }
};

/** Read a string flag value (undefined when unset or boolean). */
export const strFlag = (
  values: Record<string, string | boolean | (string | boolean)[]>,
  name: string,
): string | undefined => {
  const v = values[name];
  return typeof v === "string" ? v : undefined;
};

/** Read a boolean flag value (true only when explicitly set). */
export const boolFlag = (
  values: Record<string, string | boolean | (string | boolean)[]>,
  name: string,
): boolean => values[name] === true;
