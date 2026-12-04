import { statSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

export type Agent = "claude" | "codex";
export const agentLabel = (agent: Agent): string => (agent === "claude" ? "Claude Code" : "Codex");

/** The environment variable that points each agent at a configuration directory. */
export const HOME_VARIABLE: Record<Agent, string> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
};

/**
 * The environment for one of an agent's configuration directories. No `home`
 * keeps this process's environment, `""` is the agent's own default directory
 * (the variable is removed), and a path is that directory.
 */
export const agentEnv = (
  agent: Agent,
  home?: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => {
  if (home === undefined) return env;
  const variable = HOME_VARIABLE[agent];
  const next = { ...env };
  // Windows matches variable names without regard to case.
  for (const key of Object.keys(next))
    if (key === variable || (process.platform === "win32" && key.toUpperCase() === variable))
      delete next[key];
  if (home) next[variable] = home;
  return next;
};

/** The CLIs can be .cmd shims on Windows. */
export const quoteForCmd = (arg: string): string =>
  /^[A-Za-z0-9_\-:/.@=]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;

export function startAgent(
  agent: Agent,
  args: string[],
  interactive: true,
  home?: string,
): ReturnType<typeof spawn>;
export function startAgent(
  agent: Agent,
  args: string[],
  interactive?: false,
  home?: string,
): import("node:child_process").ChildProcessWithoutNullStreams;
export function startAgent(agent: Agent, args: string[], interactive = false, home?: string) {
  const windows = process.platform === "win32";
  return spawn(agent, windows ? args.map(quoteForCmd) : args, {
    stdio: interactive ? "inherit" : "pipe",
    env: agentEnv(agent, home),
    shell: windows,
    timeout: interactive ? undefined : 120_000,
    windowsHide: !interactive,
  });
}

/** How long `runAgent` waits for an agent command before it stops waiting, a little after the spawn timeout. */
const HARD_TIMEOUT_MS = 125_000;

/** cmd.exe localizes its missing-command error. Probe PATH before asking it to run a shim. */
export function windowsAgentOnPath(agent: Agent, path: string, pathExt: string): boolean {
  return path
    .split(";")
    .filter(Boolean)
    .some((dir) =>
      pathExt
        .split(";")
        .filter(Boolean)
        .some((ext) =>
          statSync(join(dir.replace(/^"|"$/g, ""), agent + ext), {
            throwIfNoEntry: false,
          })?.isFile(),
        ),
    );
}

export const runAgent = async (
  agent: Agent,
  args: string[],
  home?: string,
): Promise<{
  ok: boolean;
  stdout: string;
  stderr: string;
  missing: boolean;
}> => {
  if (
    process.platform === "win32" &&
    !windowsAgentOnPath(agent, process.env.PATH ?? "", process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
  ) {
    return { ok: false, stdout: "", stderr: "", missing: true };
  }
  const child = startAgent(agent, args, false, home);
  child.stdin.end();
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  return new Promise((resolve) => {
    // The spawn timeout only asks the agent to stop. One that does not, or that leaves
    // something holding its output open, must not hang setup: give up on it here.
    const giveUp = setTimeout(() => {
      child.kill("SIGKILL");
      // Something it started may still hold its output open: let go of it, or Node stays alive.
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      resolve({ ok: false, stdout, stderr: stderr || "timed out", missing: false });
    }, HARD_TIMEOUT_MS);
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(giveUp);
      resolve({ ok: false, stdout, stderr: err.message, missing: err.code === "ENOENT" });
    });
    child.on("close", (code) => {
      clearTimeout(giveUp);
      resolve({
        ok: code === 0,
        stdout,
        stderr,
        missing: false,
      });
    });
  });
};

export const signInToServer = (agent: Agent, name: string, home?: string): Promise<boolean> =>
  new Promise((resolve) => {
    const child = startAgent(agent, ["mcp", "login", name], true, home);
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
