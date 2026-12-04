/**
 * What `setup` checks before it changes anything: whether it runs on the
 * person's own computer, and whether the tools it drives are new enough.
 * Nothing here uses the network, and a version that cannot be read is never
 * called too old.
 */

/**
 * The oldest Claude Code setup works with: the first with `claude mcp login`,
 * which signs in to Glassray (2.1.185 answers "unknown command 'login'").
 * It is also new enough for `--safe-mode` (first in 2.1.169), which Glassray's
 * evaluator runner starts Claude Code with. Raise it when setup needs
 * something newer.
 */
export const CLAUDE_CODE_MIN_VERSION = "2.1.186";

/** The oldest Node the CLI runs on (the `engines` field of package.json). */
export const NODE_MIN_VERSION = "20.6.0";

/** A version that is older than the one needed. */
export interface TooOld {
  found: string;
  minimum: string;
}

/** The three numbers of a version, read from a line such as `2.1.87 (Claude Code)`; null when the line has none. */
const versionParts = (line: string): [number, number, number] | null => {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(line);
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null;
};

/**
 * Whether the version in `line` is older than `minimum`: the version found and
 * the minimum, or null when it is new enough. A line with no version number in
 * it is not called too old, since nothing is known about it.
 */
export const olderThan = (line: string, minimum: string): TooOld | null => {
  const found = versionParts(line);
  const needed = versionParts(minimum);
  if (!found || !needed) return null;
  const at = found.findIndex((part, i) => part !== needed[i]);
  if (at === -1 || found[at]! > needed[at]!) return null;
  return { found: found.join("."), minimum };
};

/**
 * Whether the Claude Code that printed this for `--version` is older than
 * setup needs. Only a line that starts with a version counts (`2.1.87 (Claude
 * Code)`): a number inside a warning some wrapper printed first is not one.
 */
export const claudeCodeTooOld = (versionOutput: string): TooOld | null => {
  const line = versionOutput.split("\n").find((text) => /^\s*\d+\.\d+\.\d+\b/.test(text));
  return line ? olderThan(line, CLAUDE_CODE_MIN_VERSION) : null;
};

/** Whether this Node is older than the CLI needs. */
export const nodeTooOld = (version: string = process.versions.node): TooOld | null =>
  olderThan(version, NODE_MIN_VERSION);

/**
 * Whether this is a Claude Code cloud session (Claude Code on the web): a
 * remote machine, not the person's computer. Claude Code sets
 * `CLAUDE_CODE_REMOTE=true` in one. Setup cannot work there: the Claude Code it
 * would configure is the sandbox's, and no browser it opens reaches the person.
 */
export const isCloudSession = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.CLAUDE_CODE_REMOTE === "true";

/**
 * Whether a browser opened from here would appear in front of the person: not
 * over SSH, and not on a Linux machine with no display (a container, a dev
 * box). Setup then leaves the sign-in to the person instead of waiting on a
 * page nobody can see.
 */
export const canOpenBrowser = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean => {
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  return true;
};

/** Whether this is a CI job: `CI` set to anything but an explicit no. */
export const inCi = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.CI !== undefined && !/^(|0|false|no)$/i.test(env.CI);
