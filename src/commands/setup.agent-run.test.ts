/** `setup` run the way a coding agent runs it: no terminal, nobody to answer a question. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Context } from "../lib/context.js";
import { addServer, listServers, type ServerList } from "../lib/agent-mcp.js";
import { runAgent } from "../lib/agent-process.js";
import { clearSignIn, signInRunning, startSignIn } from "../lib/background-sign-in.js";
import { loadConnectionContexts } from "../lib/connection-context.js";
import { card } from "../lib/ui.js";
import { cmdSetup } from "./setup.js";

vi.mock("../lib/setup-menu.js", () => ({
  setupMenu: vi.fn(),
  setupLoading: vi.fn(() => ({ stop: vi.fn() })),
}));
vi.mock("../lib/device-auth.js", () => ({ runDeviceAuth: vi.fn() }));
vi.mock("../lib/http.js", () => ({ orgListSupport: vi.fn(), getConfig: vi.fn(), getOrgs: vi.fn() }));
vi.mock("../lib/agent-process.js", { spy: true });
vi.mock("../lib/agent-homes.js", async (original) => ({
  ...(await original<typeof import("../lib/agent-homes.js")>()),
  findAgentHomes: vi.fn(async () => [{ home: "", asked: true }]),
}));
vi.mock("../lib/connection-context.js", () => ({ loadConnectionContexts: vi.fn() }));
vi.mock("../lib/agent-mcp.js", { spy: true });
vi.mock("../lib/ui.js", { spy: true });
vi.mock("../lib/prompt.js", { spy: true });
vi.mock("../lib/background-sign-in.js", async (original) => ({
  ...(await original<typeof import("../lib/background-sign-in.js")>()),
  startSignIn: vi.fn(),
  signInRunning: vi.fn(),
  clearSignIn: vi.fn(),
}));

const endpoint = "https://app.glassray.ai";
const ctx = { endpoint, json: false } as Context;
const saved = { CI: process.env.CI, REMOTE: process.env.CLAUDE_CODE_REMOTE };

/** Claude Code at `version` and no Codex. */
const claudeOnly = (version: string): void => {
  vi.mocked(runAgent).mockImplementation(async (agent) => ({
    ok: agent === "claude",
    missing: agent === "codex",
    stdout: `${version} (Claude Code)\n`,
    stderr: "",
  }));
};

/** One Claude Code with no Glassray server; `addServer` adds one that needs sign-in. */
const emptyClaude = (): ServerList => {
  const list: ServerList = { names: new Set(), servers: [] };
  vi.mocked(listServers).mockImplementation(async () => structuredClone(list));
  vi.mocked(addServer).mockImplementation(async (_agent, name, url) => {
    list.names.add(name);
    list.servers.push({ name, url, kind: "manual", needsSignIn: true });
  });
  return list;
};

/** Everything the last block printed, as one string. */
const printed = (): string => (vi.mocked(card).mock.calls.at(-1)?.[0] ?? []).join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(card).mockImplementation(() => {});
  delete process.env.CI;
  delete process.env.CLAUDE_CODE_REMOTE;
  process.exitCode = undefined;
});
afterEach(() => {
  if (saved.CI === undefined) delete process.env.CI;
  else process.env.CI = saved.CI;
  if (saved.REMOTE === undefined) delete process.env.CLAUDE_CODE_REMOTE;
  else process.env.CLAUDE_CODE_REMOTE = saved.REMOTE;
  process.exitCode = undefined;
});

it("stops at once in a cloud session, before it looks at or changes anything", async () => {
  process.env.CLAUDE_CODE_REMOTE = "true";
  await cmdSetup(ctx, []);
  expect(printed()).toContain("Glassray setup cannot run here. Nothing was changed.");
  expect(printed()).toContain("For the agent running this: stop.");
  expect(process.exitCode).toBe(1);
  expect(runAgent).not.toHaveBeenCalled();
  expect(addServer).not.toHaveBeenCalled();
});

it("stops on a Claude Code that is too old, naming both versions, and adds nothing", async () => {
  claudeOnly("2.1.87");
  emptyClaude();
  await cmdSetup(ctx, []);
  expect(printed()).toContain("Claude Code here is 2.1.87");
  expect(printed()).toContain("needs 2.1.186 or newer");
  expect(printed()).toContain("npx @glassray/cli@latest setup");
  expect(process.exitCode).toBe(1);
  expect(listServers).not.toHaveBeenCalled();
  expect(addServer).not.toHaveBeenCalled();
});

it("fails with one line under --json for the same two stops", async () => {
  claudeOnly("2.1.87");
  await expect(cmdSetup({ endpoint, json: true } as Context, [])).rejects.toThrow(
    "needs 2.1.186 or newer",
  );
  process.env.CLAUDE_CODE_REMOTE = "true";
  await expect(cmdSetup({ endpoint, json: true } as Context, [])).rejects.toThrow("cloud session");
});

it("carries on with a version it cannot read", async () => {
  claudeOnly("some-dev-build");
  emptyClaude();
  vi.mocked(startSignIn).mockResolvedValue({ kind: "unsupported" });
  await cmdSetup(ctx, []);
  expect(addServer).toHaveBeenCalledTimes(1);
});

it("signs in by itself and says which organization and project it is connected to", async () => {
  claudeOnly("2.1.336");
  const list = emptyClaude();
  vi.mocked(startSignIn).mockImplementation(async () => {
    // The person signs in: the agent's own list stops saying it needs authentication.
    for (const server of list.servers) server.needsSignIn = false;
    return { kind: "started", at: Date.now() };
  });
  vi.mocked(signInRunning).mockReturnValue(false);
  vi.mocked(loadConnectionContexts).mockImplementation(async (_agent, servers) => {
    for (const server of servers)
      if (!server.needsSignIn)
        server.context = {
          organization: { id: "org_1", name: "Acme Robotics" },
          project: { id: "proj_1", name: "Production" },
        };
  });
  await cmdSetup(ctx, []);
  expect(startSignIn).toHaveBeenCalledWith({ agent: "claude", home: "", name: "glassray" });
  expect(clearSignIn).toHaveBeenCalled();
  expect(printed()).toContain("Glassray setup: connected.");
  expect(printed()).toContain("in the organization Acme Robotics and the project Production");
  expect(printed()).not.toContain("claude mcp login");
  expect(process.exitCode).toBeUndefined();
});

it("says it is waiting, and to run the same command again, when the person has not signed in yet", async () => {
  claudeOnly("2.1.336");
  emptyClaude();
  vi.mocked(startSignIn).mockResolvedValue({ kind: "running" });
  // The sign-in ends without the person having signed in.
  vi.mocked(signInRunning).mockReturnValue(false);
  await cmdSetup({ endpoint: "http://localhost:3000", json: false } as Context, []);
  expect(printed()).toContain("Glassray setup: waiting for sign-in.");
  expect(printed()).toContain("npx @glassray/cli@latest setup --endpoint http://localhost:3000");
  expect(printed()).not.toContain("mcp login");
  expect(process.exitCode).toBeUndefined();
});

it("gives the person one thing to do when the sign-in cannot be opened from here", async () => {
  claudeOnly("2.1.336");
  emptyClaude();
  vi.mocked(startSignIn).mockResolvedValue({ kind: "unsupported" });
  await cmdSetup(ctx, []);
  expect(printed()).toContain("Glassray setup: one step needs the person.");
  // The command may be prefixed for another configuration directory, so match its end.
  expect(printed()).toContain("claude mcp login glassray`");
});

it("stops waiting after several runs", async () => {
  claudeOnly("2.1.336");
  emptyClaude();
  vi.mocked(startSignIn).mockResolvedValue({ kind: "too-many" });
  await cmdSetup(ctx, []);
  expect(printed()).toContain("Glassray setup: the sign-in has not finished.");
  expect(printed()).toContain("stop running setup");
});

it.each([
  ["CI is set", [], { CI: "true" }],
  ["--no-login is passed", ["--no-login"], {}],
] as const)("never opens a browser by itself when %s", async (_why, args, env) => {
  Object.assign(process.env, env);
  claudeOnly("2.1.336");
  emptyClaude();
  await cmdSetup(ctx, [...args]);
  expect(startSignIn).not.toHaveBeenCalled();
  expect(printed()).toContain("claude mcp login glassray");
});
