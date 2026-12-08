/**
 * Find every configuration directory an agent is used with on this machine.
 *
 * `CLAUDE_CONFIG_DIR` and `CODEX_HOME` let one person keep several separate
 * configurations of the same agent (two accounts, a proxy). Each has its own
 * MCP servers and its own sign-ins, so setup has to visit each one.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { HOME_VARIABLE, type Agent } from "./agent-process.js";
import { CliError } from "./errors.js";

/** The agent's own directory, used when its variable is not set. See `agentEnv`. */
export const DEFAULT_HOME = "";

export interface AgentHome {
  /** A directory, or `DEFAULT_HOME`. */
  home: string;
  /** The person's shell or a flag points here, so a failure to read it is an error. */
  asked: boolean;
  /** The directory this process runs with (its variable, else the default): the one the running agent uses. */
  current: boolean;
}

/** The name each agent's directories start with, in the user's home directory. */
const DIRECTORY: Record<Agent, string> = { claude: ".claude", codex: ".codex" };

/** Shell startup files that may set the variable, for example inside a function or alias. */
const SHELL_FILES = [
  ".zshenv",
  ".zprofile",
  ".zshrc",
  ".bash_profile",
  ".bashrc",
  ".profile",
  join(".config", "fish", "config.fish"),
];

/** Where the agent's default configuration lives, to tell whether it has been used. */
const defaultDirectory = (agent: Agent, userHome: string): string =>
  agent === "claude" ? userHome : join(userHome, DIRECTORY.codex);

/**
 * Whether an agent has been run with this directory. An empty or leftover folder has not.
 * A configuration file that is there but cannot be read counts as used, so that setup
 * tries the directory and reports the failure instead of passing over it in silence.
 */
async function used(agent: Agent, dir: string): Promise<boolean> {
  if (agent === "codex") {
    for (const file of ["config.toml", "auth.json"]) {
      if ((await stat(join(dir, file)).catch(() => null))?.isFile()) return true;
    }
    return false;
  }
  try {
    const config: unknown = JSON.parse(await readFile(join(dir, ".claude.json"), "utf8"));
    if (config === null || typeof config !== "object") return false;
    const { numStartups, projects } = config as { numStartups?: unknown; projects?: unknown };
    return (
      (typeof numStartups === "number" && numStartups > 0) ||
      (projects !== null && typeof projects === "object" && Object.keys(projects).length > 0)
    );
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** A line of shell without its comment: a `#` that starts a word outside quotes ends the line. */
function withoutComment(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quote) {
      if (char === "\\" && quote === '"') i++;
      else if (char === quote) quote = "";
    } else if (char === "\\") i++;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "#" && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(0, i);
  }
  return line;
}

/** The directories a shell file assigns to `variable`. Only `~` and `$HOME` are expanded. */
export function homesInShellFile(text: string, variable: string, userHome: string): string[] {
  const found: string[] = [];
  const assignment = new RegExp(
    `\\b${variable}(?:=|\\s+)(?:"([^"\\n]+)"|'([^'\\n]+)'|([^\\s;)}"'\`]+))`,
    "g",
  );
  for (const line of text.split("\n")) {
    for (const match of withoutComment(line).matchAll(assignment)) {
      const value = (match[1] ?? match[2] ?? match[3] ?? "")
        .replace(/^~(?=$|\/)/, userHome)
        .replace(/\$\{HOME\}|\$HOME\b/g, userHome);
      // Another variable or a command substitution: its value is not known here.
      if (/[$`]/.test(value) || !isAbsolute(value)) continue;
      found.push(resolve(value));
    }
  }
  return found;
}

export interface HomeSearch {
  /** Directories named with `--claude-home` or `--codex-home`. */
  extra?: string[];
  env?: NodeJS.ProcessEnv;
  userHome?: string;
}

/**
 * The configuration directories to set up for an agent: the one this process
 * runs with first, then the agent's default, then any other directory that the
 * agent has been run with (a sibling such as `~/.claude-work`, or one a shell
 * startup file assigns).
 */
export async function findAgentHomes(agent: Agent, search: HomeSearch = {}): Promise<AgentHome[]> {
  const env = search.env ?? process.env;
  const userHome = search.userHome ?? homedir();
  const variable = HOME_VARIABLE[agent];
  const homes: AgentHome[] = [];
  const seen = new Set<string>();
  const codexDefault = join(userHome, DIRECTORY.codex);
  /** One key per real directory, so a symlink or a second spelling is not set up twice. */
  const key = async (home: string): Promise<string> => {
    if (home === DEFAULT_HOME) return DEFAULT_HOME;
    const real = await realpath(home).catch(() => resolve(home));
    // CODEX_HOME=~/.codex is the default. CLAUDE_CONFIG_DIR=~/.claude is not: it reads another file.
    if (agent === "codex" && real === (await realpath(codexDefault).catch(() => codexDefault)))
      return DEFAULT_HOME;
    return real;
  };
  const add = async (home: string, asked: boolean, current = false): Promise<void> => {
    const id = await key(home);
    if (seen.has(id)) return;
    seen.add(id);
    homes.push({ home: id === DEFAULT_HOME ? DEFAULT_HOME : home, asked, current });
  };

  await add(env[variable] || DEFAULT_HOME, true, true);
  for (const dir of search.extra ?? []) {
    const path = resolve(dir.replace(/^~(?=$|[\\/])/, userHome));
    if (!(await stat(path).catch(() => null))?.isDirectory())
      throw new CliError(`${path} is not a directory`);
    await add(path, true);
  }
  if (await used(agent, defaultDirectory(agent, userHome))) await add(DEFAULT_HOME, false);

  const candidates: string[] = [];
  for (const entry of await readdir(userHome, { withFileTypes: true }).catch(() => [])) {
    if (entry.name.startsWith(DIRECTORY[agent])) candidates.push(join(userHome, entry.name));
  }
  for (const file of SHELL_FILES) {
    const text = await readFile(join(userHome, file), "utf8").catch(() => "");
    if (text.includes(variable)) candidates.push(...homesInShellFile(text, variable, userHome));
  }
  for (const dir of [...new Set(candidates)].sort()) {
    if ((await stat(dir).catch(() => null))?.isDirectory() && (await used(agent, dir)))
      await add(dir, false);
  }
  return homes;
}

/** A short name for a directory: `default`, or its path with the home directory as `~`. */
export function homeLabel(home: string, userHome = homedir()): string {
  if (home === DEFAULT_HOME) return "default";
  return home === userHome || home.startsWith(userHome + sep)
    ? "~" + home.slice(userHome.length)
    : home;
}

const shellWord = (text: string): string =>
  /^[A-Za-z0-9_\-:/.@=~]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;

/** The command a person types in this shell to run the agent with one of its directories. */
export function agentCommand(
  agent: Agent,
  home: string,
  args: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const variable = HOME_VARIABLE[agent];
  const command = `${agent} ${args}`;
  if (home === (env[variable] || DEFAULT_HOME)) return command;
  return home === DEFAULT_HOME
    ? `env -u ${variable} ${command}`
    : `${variable}=${shellWord(home)} ${command}`;
}
