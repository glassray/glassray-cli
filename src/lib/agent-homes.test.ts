import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agentCommand, findAgentHomes, homeLabel, homesInShellFile } from "./agent-homes.js";
import { agentEnv } from "./agent-process.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "glassray-homes-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

/** A Claude configuration directory that has been used, or a leftover one. */
async function claudeDir(dir: string, config: object = { numStartups: 3 }): Promise<string> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ".claude.json"), JSON.stringify(config));
  return dir;
}

it("finds used Claude directories next to the default and in shell startup files", async () => {
  await writeFile(join(home, ".claude.json"), JSON.stringify({ projects: { "/repo": {} } }));
  const pool = await claudeDir(join(home, ".claude-pool"));
  const elsewhere = await claudeDir(join(home, "accounts", "work"), { projects: { "/a": {} } });
  // Leftovers: a first-start stub, an empty folder, and a directory that only a comment names.
  await claudeDir(join(home, ".claude"), { userID: "x", projects: {} });
  await mkdir(join(home, ".claude-empty"));
  await claudeDir(join(home, "commented"));
  await writeFile(
    join(home, ".zshrc"),
    [
      'claude-1() { ( unset CLAUDE_CONFIG_DIR; command claude "$@" ); }',
      'claude-pool() { CLAUDE_CONFIG_DIR="$HOME/.claude-pool" command claude "$@"; }',
      "alias claude-work='CLAUDE_CONFIG_DIR=~/accounts/work claude'",
      "# export CLAUDE_CONFIG_DIR=$HOME/commented",
      "export CLAUDE_CONFIG_DIR=$SOMEWHERE/else",
    ].join("\n"),
  );
  expect(await findAgentHomes("claude", { env: {}, userHome: home })).toEqual([
    { home: "", asked: true, current: true },
    { home: pool, asked: false, current: false },
    { home: elsewhere, asked: false, current: false },
  ]);
});

it("puts this shell's directory first and still reaches the default", async () => {
  await writeFile(join(home, ".claude.json"), JSON.stringify({ numStartups: 1 }));
  const pool = await claudeDir(join(home, ".claude-pool"));
  await symlink(pool, join(home, ".claude-link"));
  expect(
    await findAgentHomes("claude", { env: { CLAUDE_CONFIG_DIR: pool }, userHome: home }),
  ).toEqual([
    { home: pool, asked: true, current: true },
    { home: "", asked: false, current: false },
  ]);
});

it("leaves out a default that was never used, and takes a directory from a flag as it is", async () => {
  const fresh = join(home, "fresh");
  await mkdir(fresh);
  const pool = await claudeDir(join(home, ".claude-pool"));
  expect(
    await findAgentHomes("claude", {
      env: { CLAUDE_CONFIG_DIR: pool },
      userHome: home,
      extra: [fresh],
    }),
  ).toEqual([
    { home: pool, asked: true, current: true },
    { home: fresh, asked: true, current: false },
  ]);
  await expect(
    findAgentHomes("claude", { env: {}, userHome: home, extra: [join(home, "missing")] }),
  ).rejects.toThrow("is not a directory");
});

it("treats CODEX_HOME=~/.codex as the default and finds a second Codex directory", async () => {
  for (const dir of [".codex", ".codex-work", ".codex-empty"]) await mkdir(join(home, dir));
  await writeFile(join(home, ".codex", "config.toml"), "");
  await writeFile(join(home, ".codex-work", "auth.json"), "{}");
  expect(
    await findAgentHomes("codex", { env: { CODEX_HOME: join(home, ".codex") }, userHome: home }),
  ).toEqual([
    { home: "", asked: true, current: true },
    { home: join(home, ".codex-work"), asked: false, current: false },
  ]);
});

it("reads fish and quoted assignments, and skips values it cannot know", () => {
  const text = [
    "set -gx CLAUDE_CONFIG_DIR $HOME/.claude-fish",
    'export CLAUDE_CONFIG_DIR="${HOME}/My Claude"',
    'echo "$CLAUDE_CONFIG_DIR is set"',
    "CLAUDE_CONFIG_DIR=$(pick-dir) claude",
    "CLAUDE_CONFIG_DIR=relative/dir claude",
    "echo ready # CLAUDE_CONFIG_DIR=/srv/archived",
    "  # CLAUDE_CONFIG_DIR=/srv/indented",
    `echo "a # b" 'c # d' it\\'s; CLAUDE_CONFIG_DIR=/srv/after-quotes claude # CLAUDE_CONFIG_DIR=/srv/no`,
    "CLAUDE_CONFIG_DIR=/srv/with#hash claude",
  ].join("\n");
  expect(homesInShellFile(text, "CLAUDE_CONFIG_DIR", "/home/me")).toEqual([
    "/home/me/.claude-fish",
    "/home/me/My Claude",
    "/srv/after-quotes",
    "/srv/with#hash",
  ]);
});

it("names a directory and gives the command that reaches it from this shell", () => {
  expect(homeLabel("", "/home/me")).toBe("default");
  expect(homeLabel("/home/me/.claude-pool", "/home/me")).toBe("~/.claude-pool");
  expect(homeLabel("/srv/claude", "/home/me")).toBe("/srv/claude");
  const pool = "/home/me/.claude-pool";
  expect(agentCommand("claude", "", "mcp login x", {})).toBe("claude mcp login x");
  expect(agentCommand("claude", pool, "mcp login x", { CLAUDE_CONFIG_DIR: pool })).toBe(
    "claude mcp login x",
  );
  expect(agentCommand("claude", "", "mcp login x", { CLAUDE_CONFIG_DIR: pool })).toBe(
    "env -u CLAUDE_CONFIG_DIR claude mcp login x",
  );
  expect(agentCommand("codex", "/home/me/My Codex", "mcp login x", {})).toBe(
    "CODEX_HOME='/home/me/My Codex' codex mcp login x",
  );
});

it("builds the environment for a directory without touching the other agent's variable", () => {
  const env = { CLAUDE_CONFIG_DIR: "/a", CODEX_HOME: "/c", PATH: "/bin" };
  expect(agentEnv("claude", undefined, env)).toBe(env);
  expect(agentEnv("claude", "", env)).toEqual({ CODEX_HOME: "/c", PATH: "/bin" });
  expect(agentEnv("claude", "/b", env)).toEqual({
    CLAUDE_CONFIG_DIR: "/b",
    CODEX_HOME: "/c",
    PATH: "/bin",
  });
});

it("keeps a directory whose configuration is there but cannot be read, so setup reports it", async () => {
  await writeFile(join(home, ".claude.json"), JSON.stringify({ numStartups: 1 }));
  await mkdir(join(home, ".claude-broken"));
  await writeFile(join(home, ".claude-broken", ".claude.json"), "{ not json");
  await mkdir(join(home, ".claude-locked", ".claude.json"), { recursive: true });
  expect(await findAgentHomes("claude", { env: {}, userHome: home })).toEqual([
    { home: "", asked: true, current: true },
    { home: join(home, ".claude-broken"), asked: false, current: false },
    { home: join(home, ".claude-locked"), asked: false, current: false },
  ]);
});
