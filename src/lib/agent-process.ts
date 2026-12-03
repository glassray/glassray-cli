import { statSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

export type Agent = "claude" | "codex";
export const agentLabel = (agent: Agent): string => (agent === "claude" ? "Claude Code" : "Codex");

/** The CLIs can be .cmd shims on Windows. */
export const quoteForCmd = (arg: string): string =>
  /^[A-Za-z0-9_\-:/.@=]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;

export function startAgent(
  agent: Agent,
  args: string[],
  interactive: true,
): ReturnType<typeof spawn>;
export function startAgent(
  agent: Agent,
  args: string[],
  interactive?: false,
): import("node:child_process").ChildProcessWithoutNullStreams;
export function startAgent(agent: Agent, args: string[], interactive = false) {
  const windows = process.platform === "win32";
  return spawn(agent, windows ? args.map(quoteForCmd) : args, {
    stdio: interactive ? "inherit" : "pipe",
    shell: windows,
    timeout: interactive ? undefined : 120_000,
    windowsHide: !interactive,
  });
}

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
  const child = startAgent(agent, args);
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
    child.on("error", (err: NodeJS.ErrnoException) =>
      resolve({ ok: false, stdout, stderr: err.message, missing: err.code === "ENOENT" }),
    );
    child.on("close", (code) =>
      resolve({
        ok: code === 0,
        stdout,
        stderr,
        missing: false,
      }),
    );
  });
};

export const signInToServer = (agent: Agent, name: string): Promise<boolean> =>
  new Promise((resolve) => {
    const child = startAgent(agent, ["mcp", "login", name], true);
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
