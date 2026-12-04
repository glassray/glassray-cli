/** `setup` run the way a coding agent runs it: no terminal, nobody to answer a question. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Context } from "../lib/context.js";
import { addServer, listServers, type ServerList } from "../lib/agent-mcp.js";
import { runAgent } from "../lib/agent-process.js";
import { clearSignIn, signInRunning, startSignIn } from "../lib/background-sign-in.js";
import { loadConnectionContexts } from "../lib/connection-context.js";
import { canOpenBrowser } from "../lib/requirements.js";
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
// A browser can be opened, whatever machine runs the tests; one test turns it off.
vi.mock("../lib/requirements.js", async (original) => ({
  ...(await original<typeof import("../lib/requirements.js")>()),
  canOpenBrowser: vi.fn(() => true),
}));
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
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.mocked(canOpenBrowser).mockReturnValue(true);
  vi.mocked(loadConnectionContexts).mockResolvedValue(undefined);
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
  // The sign-in stays open, and the run's time is used up.
  vi.mocked(signInRunning).mockReturnValue(true);
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => (now += 100_000));
  await cmdSetup({ endpoint: "http://localhost:3000", json: false } as Context, []);
  expect(printed()).toContain("Glassray setup: waiting for sign-in.");
  expect(printed()).toContain("npx @glassray/cli@latest setup --endpoint http://localhost:3000");
  expect(printed()).not.toContain("mcp login");
  expect(process.exitCode).toBeUndefined();
});

it("stops waiting 70 seconds after the run began, and not before", async () => {
  claudeOnly("2.1.336");
  emptyClaude();
  vi.mocked(startSignIn).mockResolvedValue({ kind: "running" });
  vi.mocked(signInRunning).mockReturnValue(true);
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  try {
    let done = false;
    const run = cmdSetup(ctx, []).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(69_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await run;
    expect(done).toBe(true);
    expect(printed()).toContain("Glassray setup: waiting for sign-in.");
  } finally {
    vi.useRealTimers();
  }
});

it("does not say the page is open when the sign-in ended without the person signing in", async () => {
  claudeOnly("2.1.336");
  emptyClaude();
  vi.mocked(startSignIn).mockResolvedValue({ kind: "running" });
  vi.mocked(signInRunning).mockReturnValue(false);
  await cmdSetup(ctx, []);
  expect(printed()).toContain("Glassray setup: the sign-in ended before it was finished.");
  expect(printed()).not.toContain("is open in the person's browser");
});

it("leaves the sign-in to the person where no browser can be shown to them", async () => {
  claudeOnly("2.1.336");
  emptyClaude();
  vi.mocked(canOpenBrowser).mockReturnValue(false);
  await cmdSetup(ctx, []);
  expect(startSignIn).not.toHaveBeenCalled();
  expect(printed()).toContain("Glassray setup: one step needs the person.");
});

it("keeps what it knew about the other connections when one signs in", async () => {
  claudeOnly("2.1.336");
  const base = endpoint + "/api/public/mcp";
  const list: ServerList = {
    names: new Set(["glassray", "acme"]),
    servers: [
      { name: "glassray", url: base, kind: "manual", needsSignIn: false },
      {
        name: "acme",
        url: base + "?org=org_A",
        kind: "pinned",
        organizationId: "org_A",
        needsSignIn: true,
      },
    ],
  };
  vi.mocked(listServers).mockImplementation(async () => structuredClone(list));
  vi.mocked(startSignIn).mockImplementation(async () => {
    list.servers[1]!.needsSignIn = false;
    return { kind: "started", at: Date.now() };
  });
  vi.mocked(signInRunning).mockReturnValue(false);
  vi.mocked(loadConnectionContexts).mockImplementation(async (_agent, servers) => {
    for (const server of servers)
      if (!server.needsSignIn && !server.context)
        server.context = {
          organization: { id: "org_A", name: server.name === "acme" ? "Acme" : "Home" },
          project: { id: "proj_1", name: "Production" },
        };
  });
  await cmdSetup(ctx, ["--org", "org_A"]);
  expect(printed()).toContain("Glassray setup: connected.");
  expect(printed()).toContain("Organization: Home");
  expect(printed()).toContain("Organization: Acme");
  expect(printed()).not.toContain("name not available");
});

it("does not say connected when another agent failed", async () => {
  vi.mocked(runAgent).mockResolvedValue({
    ok: true,
    stdout: "2.1.336 (Claude Code)\n",
    stderr: "",
    missing: false,
  });
  const lists: Record<string, ServerList> = {
    claude: {
      names: new Set(["glassray"]),
      servers: [
        { name: "glassray", url: endpoint + "/api/public/mcp", kind: "manual", needsSignIn: false },
      ],
    },
  };
  vi.mocked(listServers).mockImplementation(async (agent) => {
    if (agent === "codex") throw new Error("codex mcp list failed");
    return structuredClone(lists[agent]!);
  });
  await cmdSetup(ctx, []);
  expect(printed()).toContain("Glassray setup: not finished.");
  expect(printed()).toContain("codex mcp list failed");
  expect(printed()).not.toContain("Glassray setup: connected.");
  expect(process.exitCode).toBe(1);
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
