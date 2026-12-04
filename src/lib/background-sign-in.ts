/**
 * Sign in to an agent's MCP server when setup has no terminal, which is how a
 * coding agent runs it. `claude mcp login` refuses to start without a
 * terminal, so it is started under a pseudo-terminal (`script`, which macOS
 * and Linux ship) and left running on its own: it opens the browser and waits
 * for the person. Setup waits for it for a while; a later run of setup finds
 * the same sign-in and waits on, so a second browser tab is not opened for a
 * sign-in that is still open.
 *
 * Nothing the sign-in prints is read or kept: its output is discarded, so no
 * link or code can reach setup's output.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentEnv, type Agent } from "./agent-process.js";
import { configDir } from "./config.js";

/** One connection to sign in to: the agent, its configuration directory and the server's name. */
export interface SignInKey {
  agent: Agent;
  home: string;
  name: string;
}

/** What is remembered about a sign-in that was started, so a later run can find it. */
interface SignInState {
  pid: number;
  startedAt: number;
  /** How many runs of setup have started or waited on a sign-in for this connection without one finishing. */
  runs: number;
  /** Set while a run is starting the sign-in: `pid` is then that run of setup, not the sign-in. */
  claim?: boolean;
}

/** After this long with no sign-in open, the count of runs starts again. */
const FORGET_MS = 15 * 60 * 1000;

/** How long a run may take to start a sign-in before its claim is ignored (it crashed). */
const CLAIM_MS = 60 * 1000;

/**
 * How many runs of setup start or wait on a sign-in for one connection before
 * setup stops: about six minutes of waiting. An agent told to "run it again"
 * must not go round for ever when nobody is signing in.
 */
export const MAX_RUNS = 5;

/** Where the sign-ins in progress are remembered. */
const stateDir = (): string => join(configDir(), "sign-ins");

/** The file for one connection's sign-in. The name is a hash, so a directory path never becomes a file name. */
const statePath = (key: SignInKey): string =>
  join(
    stateDir(),
    createHash("sha256").update([key.agent, key.home, key.name].join("\0")).digest("hex").slice(0, 24) +
      ".json",
  );

/** The remembered sign-in for a connection, or null when there is none or the file cannot be read. */
const readState = (key: SignInKey): SignInState | null => {
  try {
    const state = JSON.parse(readFileSync(statePath(key), "utf8")) as Partial<SignInState>;
    if (
      typeof state.pid !== "number" ||
      typeof state.startedAt !== "number" ||
      typeof state.runs !== "number"
    )
      return null;
    return {
      pid: state.pid,
      startedAt: state.startedAt,
      runs: state.runs,
      ...(state.claim === true ? { claim: true } : {}),
    };
  } catch {
    return null;
  }
};

/** Remember a connection's sign-in. Written whole and then moved into place, so a reader never sees half a file. */
const writeState = (key: SignInKey, state: SignInState): void => {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const path = statePath(key);
  const draft = `${path}.${process.pid}.tmp`;
  writeFileSync(draft, JSON.stringify(state), { mode: 0o600 });
  renameSync(draft, path);
};

/** Whether a process is still running. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // No permission to signal it means it exists.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Whether a running process is an agent's sign-in, read from its command line.
 * A process id is reused once its process ends, so a live one alone proves
 * nothing. Where the command line cannot be read (no `ps`), it is taken to be.
 */
const isSignIn = (pid: number): boolean => {
  if (process.platform === "win32") return true;
  try {
    const command = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return /\bmcp login\b/.test(command);
  } catch {
    return alive(pid);
  }
};

/** Whether the remembered sign-in is open now (or a run is in the middle of opening it). */
const open = (state: SignInState | null): boolean => {
  if (!state || state.pid <= 0 || !alive(state.pid)) return false;
  return state.claim ? Date.now() - state.startedAt < CLAIM_MS : isSignIn(state.pid);
};

/** Quote one word for a shell command line. */
export const shellWord = (text: string): string =>
  /^[A-Za-z0-9_\-:/.@=]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * Whether a server's name can be handed to the agent's sign-in command as it
 * is. Agents accept almost any name; one that starts with a dash would be read
 * as an option, and setup does not guess at the rest.
 */
export const signInNameIsPlain = (name: string): boolean => /^[A-Za-z0-9_][A-Za-z0-9_.:@-]*$/.test(name);

/**
 * The command that runs `command` under a pseudo-terminal, or null where there
 * is no tool for it (Windows). Linux's `script` takes the command as one
 * string; macOS's and the BSDs' take it as arguments.
 */
export const underTerminal = (
  command: string[],
  platform: NodeJS.Platform = process.platform,
): [string, string[]] | null => {
  if (platform === "win32") return null;
  if (platform === "linux")
    return ["script", ["-qec", command.map(shellWord).join(" "), "/dev/null"]];
  return ["script", ["-q", "/dev/null", ...command]];
};

/** Whether a sign-in that setup started for this connection is still open. */
export const signInRunning = (key: SignInKey): boolean => open(readState(key));

/** Forget a connection's sign-in: it finished, or the connection is signed in. */
export const clearSignIn = (key: SignInKey): void => {
  rmSync(statePath(key), { force: true });
};

/** What starting a sign-in came to. */
export type SignInStart =
  /** A sign-in was started now: the browser is opening. */
  | { kind: "started"; at: number }
  /** One that an earlier run started is still open; nothing new was opened. */
  | { kind: "running" }
  /** There is no way to start one from here (no pseudo-terminal tool, or a name that is not plain). */
  | { kind: "unsupported" }
  /** Setup has started or waited on one several times and none finished, so it stops. */
  | { kind: "too-many" };

/**
 * Start the agent's sign-in for one connection, unless one is already open.
 * The sign-in runs on its own, detached from setup, with nothing connected to
 * its input or output: it must not keep setup's output pipe open, and what it
 * prints is never read.
 *
 * Two runs of setup at once must not both open the browser: a run claims the
 * connection by creating its file before it starts anything, and the run that
 * finds the file already there waits on the other's sign-in.
 */
export const startSignIn = async (key: SignInKey): Promise<SignInStart> => {
  let state = readState(key);
  // Nothing open for a long while: an old count says nothing about this attempt.
  if (state && !open(state) && Date.now() - state.startedAt > FORGET_MS) state = null;
  const runs = (state?.runs ?? 0) + 1;
  if (runs > MAX_RUNS) return { kind: "too-many" };
  if (state && open(state)) {
    writeState(key, { ...state, runs });
    return { kind: "running" };
  }
  if (!signInNameIsPlain(key.name)) return { kind: "unsupported" };
  const wrapped = underTerminal([key.agent, "mcp", "login", key.name]);
  if (!wrapped) return { kind: "unsupported" };
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  rmSync(statePath(key), { force: true });
  try {
    writeFileSync(
      statePath(key),
      JSON.stringify({ pid: process.pid, startedAt: Date.now(), runs, claim: true } satisfies SignInState),
      { mode: 0o600, flag: "wx" },
    );
  } catch {
    // Another run of setup claimed it between the two lines above.
    return { kind: "running" };
  }
  const child = spawn(wrapped[0], wrapped[1], {
    detached: true,
    stdio: "ignore",
    env: agentEnv(key.agent, key.home),
  });
  const started = await new Promise<boolean>((resolve) => {
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
  if (!started || child.pid === undefined) {
    // Keep the count, so runs that cannot start one still add up.
    writeState(key, { pid: 0, startedAt: Date.now(), runs });
    return { kind: "unsupported" };
  }
  child.unref();
  const at = Date.now();
  writeState(key, { pid: child.pid, startedAt: at, runs });
  return { kind: "started", at };
};
