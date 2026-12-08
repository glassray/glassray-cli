import { expect, it, vi } from "vitest";
import type { Context } from "../lib/context.js";
import { addServer, listServers, removeServer, type ServerList } from "../lib/agent-mcp.js";
import { findAgentHomes } from "../lib/agent-homes.js";
import { runAgent, signInToServer } from "../lib/agent-process.js";
import { confirm } from "../lib/prompt.js";
import { card, printData } from "../lib/ui.js";
import { cmdSetup } from "./setup.js";

// These tests cover runs that leave sign-in to a terminal or to the person. With CI set, a run
// without a terminal never starts a sign-in by itself (setup.agent-run.test.ts covers those).
process.env.CI = "true";

vi.mock("../lib/setup-menu.js", () => ({
  setupMenu: vi.fn(),
  setupLoading: vi.fn(() => ({ stop: vi.fn() })),
}));
vi.mock("../lib/device-auth.js", () => ({ runDeviceAuth: vi.fn() }));
vi.mock("../lib/http.js", () => ({
  orgListSupport: vi.fn(),
  getConfig: vi.fn(),
  getOrgs: vi.fn(),
}));
vi.mock("../lib/agent-process.js", { spy: true });
// Each agent has only its default configuration, whatever this machine has. Tests that
// need more override this once.
vi.mock("../lib/agent-homes.js", async (original) => ({
  ...(await original<typeof import("../lib/agent-homes.js")>()),
  findAgentHomes: vi.fn(async () => [{ home: "", asked: true }]),
}));
vi.mock("../lib/connection-context.js", () => ({ loadConnectionContexts: vi.fn() }));
vi.mock("../lib/agent-mcp.js", { spy: true });
vi.mock("../lib/ui.js", { spy: true });
vi.mock("../lib/prompt.js", { spy: true });

it("fills the missing Codex pin and preserves both configurations on rerun", async () => {
  const endpoint = "https://app.glassray.ai";
  const base = endpoint + "/api/public/mcp";
  const organizationId = "org_Acme";
  const lists: Record<"codex" | "claude", ServerList> = {
    claude: {
      names: new Set(["main", "acme"]),
      servers: [
        { name: "main", url: base, kind: "manual", needsSignIn: true },
        {
          name: "acme",
          url: base + "/?org=" + organizationId,
          kind: "pinned",
          organizationId,
          needsSignIn: true,
        },
      ],
    },
    codex: { names: new Set(["glassray"]), servers: [] },
  };
  vi.mocked(runAgent).mockResolvedValue({
    ok: true,
    stdout: "version",
    stderr: "",
    missing: false,
  });
  vi.mocked(listServers).mockImplementation(async (agent) => structuredClone(lists[agent]));
  vi.mocked(addServer).mockImplementation(async (agent, name, url) => {
    expect(lists[agent].names.has(name)).toBe(false);
    lists[agent].names.add(name);
    lists[agent].servers.push(
      url === base
        ? { name, url, kind: "manual", needsSignIn: true }
        : { name, url, kind: "pinned", organizationId, needsSignIn: true },
    );
  });
  vi.mocked(printData).mockImplementation(() => {});
  for (let i = 0; i < 2; i++) {
    await cmdSetup({ endpoint, json: true } as Context, ["--org", organizationId]);
    expect(printData).toHaveBeenLastCalledWith(
      expect.objectContaining({
        errors: [],
        agents: [
          expect.objectContaining({
            agent: "claude-code",
            confirmed: true,
            signIn: ["main", "acme"],
          }),
          expect.objectContaining({
            agent: "codex",
            confirmed: true,
            // Codex had no plain connection, so the pinned one is all it gets: one sign-in.
            signIn: ["acme"],
          }),
        ],
      }),
    );
  }
  expect(vi.mocked(addServer).mock.calls).toEqual([
    ["codex", "acme", base + "?org=" + organizationId, ""],
  ]);
  expect(signInToServer).not.toHaveBeenCalled();
});

it("adds only the requested pin where there is no plain connection, even with both base aliases taken", async () => {
  vi.clearAllMocks();
  const endpoint = "https://app.glassray.ai";
  const org = "org_Acme";
  const list: ServerList = {
    names: new Set(["glassray", "glassray-app-glassray-ai"]),
    servers: [],
  };
  vi.mocked(runAgent).mockImplementation(async (agent) => ({
    ok: agent === "codex",
    stdout: "",
    stderr: "",
    missing: agent === "claude",
  }));
  vi.mocked(listServers).mockImplementation(async () => structuredClone(list));
  vi.mocked(addServer).mockImplementation(async (_agent, name, url) => {
    list.names.add(name);
    list.servers.push({ name, url, organizationId: org, kind: "pinned", needsSignIn: true });
  });
  vi.mocked(printData).mockImplementation(() => {});
  await cmdSetup({ endpoint, json: true } as Context, ["--org", org, "--name", "acme"]);
  // No plain connection is added, so the taken base names never come into it: one connection, one sign-in.
  expect(vi.mocked(addServer).mock.calls).toEqual([
    ["codex", "acme", endpoint + "/api/public/mcp?org=" + org, ""],
  ]);
  expect(printData).toHaveBeenCalledWith(
    expect.objectContaining({
      agents: [expect.objectContaining({ agent: "codex", confirmed: true, signIn: ["acme"] })],
    }),
  );
});

it("registers both agents before opening either login and offers to resume a pending pin", async () => {
  vi.clearAllMocks();
  vi.mocked(runAgent).mockResolvedValue({ ok: true, stdout: "v1", stderr: "", missing: false });
  const endpoint = "https://app.glassray.ai";
  const base = endpoint + "/api/public/mcp";
  const lists: Record<"claude" | "codex", ServerList> = {
    claude: {
      names: new Set(["acme"]),
      servers: [
        {
          name: "acme",
          kind: "pinned",
          url: base + "?org=org_A",
          organizationId: "org_A",
          needsSignIn: true,
        },
      ],
    },
    codex: { names: new Set(), servers: [] },
  };
  vi.mocked(listServers).mockImplementation(async (agent) => structuredClone(lists[agent]));
  vi.mocked(addServer).mockImplementation(async (agent, name, url) => {
    lists[agent].servers.push({ name, url, kind: "manual", needsSignIn: true });
  });
  const streams = [process.stdin, process.stdout];
  const previous = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, "isTTY"));
  for (const stream of streams)
    Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
  vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  vi.mocked(signInToServer).mockImplementation(async () => {
    expect(addServer).toHaveBeenCalledTimes(2);
    return true;
  });
  try {
    await cmdSetup({ endpoint, json: false } as Context, []);
    expect(confirm).toHaveBeenLastCalledWith("Resume sign-in for acme in Claude Code?");
    expect(vi.mocked(signInToServer).mock.calls).toEqual([
      ["claude", "glassray", ""],
      ["claude", "acme", ""],
      ["codex", "glassray", ""],
    ]);
  } finally {
    streams.forEach((stream, i) => {
      const descriptor = previous[i];
      if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
      else Reflect.deleteProperty(stream, "isTTY");
    });
  }
});

it.each([true, false])(
  "preserves login steps when the post-registration inventory fails (json=%s)",
  async (json) => {
    vi.clearAllMocks();
    vi.mocked(runAgent).mockImplementation(async (agent) => ({
      ok: agent === "codex",
      missing: agent === "claude",
      stdout: "v1",
      stderr: "",
    }));
    vi.mocked(listServers)
      .mockResolvedValueOnce({ servers: [], names: new Set() })
      .mockRejectedValueOnce(new Error("inventory unavailable"));
    vi.mocked(addServer).mockResolvedValue(undefined);
    const ctx = { endpoint: "https://app.glassray.ai", json } as Context;
    await expect(cmdSetup(ctx, ["--org", "org_A", "--name", "acme"])).rejects.toThrow(
      "inventory unavailable",
    );
    // No plain connection was there, so only the pinned one is added.
    expect(addServer).toHaveBeenCalledTimes(1);
    expect(signInToServer).not.toHaveBeenCalled();
    if (json) {
      expect(printData).toHaveBeenCalledWith(
        expect.objectContaining({
          agents: [expect.objectContaining({ confirmed: false, signIn: ["acme"] })],
        }),
      );
    } else {
      expect(card).toHaveBeenCalledWith(
        expect.arrayContaining([expect.stringContaining("codex mcp login acme")]),
      );
    }
  },
);

it("returns from the org picker, then keeps the inventory without configuring the missing agent", async () => {
  vi.clearAllMocks();
  const { setupMenu } = await import("../lib/setup-menu.js");
  const { getConfig, getOrgs, orgListSupport } = await import("../lib/http.js");
  const { runDeviceAuth } = await import("../lib/device-auth.js");
  const streams = [process.stdin, process.stdout, process.stderr];
  const descriptors = streams.map((s) => Object.getOwnPropertyDescriptor(s, "isTTY"));
  streams.forEach((s) => Object.defineProperty(s, "isTTY", { value: true, configurable: true }));
  const endpoint = "https://app.glassray.ai";
  const server = {
    name: "glassray",
    url: endpoint + "/api/public/mcp",
    needsSignIn: false,
    kind: "manual" as const,
    context: {
      organization: { id: "org_aai", name: "Advisory AI" },
      project: { id: "proj_dev", name: "Development" },
    },
  };
  vi.mocked(runAgent).mockResolvedValue({ ok: true, stdout: "1", stderr: "", missing: false });
  vi.mocked(listServers).mockImplementation(async (agent) =>
    agent === "claude"
      ? { servers: [server], names: new Set(["glassray"]) }
      : { servers: [], names: new Set() },
  );
  vi.mocked(orgListSupport).mockResolvedValue("yes");
  vi.mocked(getConfig).mockResolvedValue({ clientId: "fixture" } as never);
  vi.mocked(getOrgs).mockResolvedValue({
    orgs: [
      { id: "org_aai", name: "Advisory AI" },
      { id: "org_vera", name: "Vera" },
    ],
  });
  vi.mocked(runDeviceAuth).mockResolvedValue({ accessToken: "fixture" } as never);
  vi.mocked(setupMenu)
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce("esc")
    .mockResolvedValueOnce(3);
  try {
    await cmdSetup({ endpoint, json: false } as Context, []);
    expect(vi.mocked(setupMenu).mock.calls.map(([menu]) => menu.title)).toEqual([
      "Set up Glassray",
      "Which organization?",
      "Set up Glassray",
    ]);
    expect(vi.mocked(setupMenu).mock.calls[0]?.[0]).toMatchObject({
      choices: ["Add an organization", "Connect Codex", "Remove a connection", "Done"],
      initial: 3,
      lines: expect.arrayContaining([
        "Claude Code",
        "  Org: Advisory AI   Project: Development",
        "Codex",
      ]),
    });
    expect(addServer).not.toHaveBeenCalled();
    expect(signInToServer).not.toHaveBeenCalled();
  } finally {
    streams.forEach((s, i) => {
      if (descriptors[i]) Object.defineProperty(s, "isTTY", descriptors[i]!);
      else Reflect.deleteProperty(s, "isTTY");
    });
  }
});

it("removes a broken connection from the menu, then shows what is left", async () => {
  vi.clearAllMocks();
  const { setupMenu } = await import("../lib/setup-menu.js");
  const streams = [process.stdin, process.stdout, process.stderr];
  const descriptors = streams.map((s) => Object.getOwnPropertyDescriptor(s, "isTTY"));
  streams.forEach((s) => Object.defineProperty(s, "isTTY", { value: true, configurable: true }));
  const endpoint = "https://app.glassray.ai";
  const broken = {
    name: "glassray",
    url: endpoint + "/api/public/mcp",
    needsSignIn: false,
    kind: "manual" as const,
    scope: "project" as const,
    attention: "Claude Code could not confirm the connection.",
    problem: "GLASSRAY_TOKEN is not set",
  };
  let claude = [broken];
  vi.mocked(runAgent).mockResolvedValue({ ok: true, stdout: "1", stderr: "", missing: false });
  vi.mocked(listServers).mockImplementation(async (agent) =>
    agent === "claude"
      ? { servers: structuredClone(claude), names: new Set(claude.map((s) => s.name)) }
      : { servers: [], names: new Set() },
  );
  vi.mocked(removeServer).mockImplementation(async () => {
    claude = [];
  });
  vi.mocked(setupMenu)
    .mockResolvedValueOnce(2) // Remove a connection
    .mockResolvedValueOnce(0) // the broken glassray
    .mockResolvedValueOnce(0) // Remove
    .mockResolvedValueOnce("esc"); // then leave the empty menu
  try {
    await cmdSetup({ endpoint, json: false } as Context, []).catch(() => {});
    const menus = vi.mocked(setupMenu).mock.calls.map(([menu]) => menu);
    expect(menus[0]).toMatchObject({
      initial: 2,
      lines: expect.arrayContaining(["  Not working: GLASSRAY_TOKEN is not set"]),
    });
    expect(menus[1]?.choices).toEqual([
      "Claude Code  ·  glassray  ·  in this repo only  ·  not working",
    ]);
    expect(menus[2]?.lines?.[0]).toContain(".mcp.json");
    expect(removeServer).toHaveBeenCalledWith(
      "claude",
      expect.objectContaining({ name: "glassray", scope: "project" }),
      "",
    );
    expect(menus[3]?.choices).toEqual(["Connect Glassray"]);
  } finally {
    streams.forEach((s, i) => {
      if (descriptors[i]) Object.defineProperty(s, "isTTY", descriptors[i]!);
      else Reflect.deleteProperty(s, "isTTY");
    });
  }
});

it("drops a removed connection even when rereading the agent fails", async () => {
  vi.clearAllMocks();
  const { setupMenu } = await import("../lib/setup-menu.js");
  const streams = [process.stdin, process.stdout, process.stderr];
  const descriptors = streams.map((s) => Object.getOwnPropertyDescriptor(s, "isTTY"));
  streams.forEach((s) => Object.defineProperty(s, "isTTY", { value: true, configurable: true }));
  const endpoint = "https://app.glassray.ai";
  const server = {
    name: "glassray",
    url: endpoint + "/api/public/mcp",
    needsSignIn: true,
    kind: "manual" as const,
    scope: "user" as const,
  };
  let reads = 0;
  vi.mocked(runAgent).mockResolvedValue({ ok: true, stdout: "1", stderr: "", missing: false });
  vi.mocked(listServers).mockImplementation(async (agent) => {
    if (agent === "codex") return { servers: [], names: new Set() };
    if (reads++ > 0) throw new Error("claude mcp list failed");
    return { servers: [structuredClone(server)], names: new Set(["glassray"]) };
  });
  vi.mocked(removeServer).mockResolvedValue();
  vi.mocked(setupMenu)
    .mockResolvedValueOnce(3) // Remove a connection (after Add, Connect Codex, Finish sign-in)
    .mockResolvedValueOnce(0) // glassray
    .mockResolvedValueOnce(0) // Remove
    .mockResolvedValueOnce(0) // Back, from the reread error
    .mockResolvedValueOnce("esc");
  try {
    await cmdSetup({ endpoint, json: false } as Context, []).catch(() => {});
    const menus = vi.mocked(setupMenu).mock.calls.map(([menu]) => menu);
    expect(menus[3]?.title).toBe("Removed glassray, but could not reread Claude Code");
    expect(menus[4]?.choices).toEqual(["Connect Glassray"]);
  } finally {
    streams.forEach((s, i) => {
      if (descriptors[i]) Object.defineProperty(s, "isTTY", descriptors[i]!);
      else Reflect.deleteProperty(s, "isTTY");
    });
  }
});

it("sets up every configuration directory an agent has, and leaves an unreadable found one alone", async () => {
  vi.clearAllMocks();
  const endpoint = "https://app.glassray.ai";
  const base = endpoint + "/api/public/mcp";
  const pool = "/home/me/.claude-pool";
  const broken = "/home/me/.claude-old";
  vi.mocked(runAgent).mockImplementation(async (agent) => ({
    ok: agent === "claude",
    missing: agent === "codex",
    stdout: "v1",
    stderr: "",
  }));
  vi.mocked(findAgentHomes).mockResolvedValueOnce([
    { home: "", asked: true, current: true },
    { home: pool, asked: false, current: false },
    { home: broken, asked: false, current: false },
  ]);
  // The default directory already has the server; the pool does not.
  const lists: Record<string, ServerList> = {
    "": {
      names: new Set(["glassray"]),
      servers: [{ name: "glassray", url: base, kind: "manual", needsSignIn: false }],
    },
    [pool]: { names: new Set(["linear"]), servers: [] },
  };
  vi.mocked(listServers).mockImplementation(async (_agent, _url, home) => {
    if (home === broken) throw new Error("claude mcp list failed");
    return structuredClone(lists[home!]!);
  });
  vi.mocked(addServer).mockImplementation(async (_agent, name, url, home) => {
    lists[home!]!.names.add(name);
    lists[home!]!.servers.push({ name, url, kind: "manual", needsSignIn: true });
  });
  vi.mocked(printData).mockImplementation(() => {});
  await cmdSetup({ endpoint, json: true } as Context, ["--yes"]);
  expect(vi.mocked(addServer).mock.calls).toEqual([["claude", "glassray", base, pool]]);
  expect(printData).toHaveBeenLastCalledWith(
    expect.objectContaining({
      // The top level stays the configuration this shell uses.
      configDir: null,
      agents: [
        expect.objectContaining({ agent: "claude-code", configDir: null, signIn: [] }),
        expect.objectContaining({ agent: "claude-code", configDir: pool, signIn: ["glassray"] }),
      ],
      skipped: ["Claude Code (/home/me/.claude-old): claude mcp list failed"],
      errors: [],
    }),
  );
});

it("signs in to each configuration directory and names it in the leftover command", async () => {
  vi.clearAllMocks();
  const endpoint = "https://app.glassray.ai";
  const pool = "/home/me/.claude-pool";
  vi.mocked(runAgent).mockImplementation(async (agent) => ({
    ok: agent === "claude",
    missing: agent === "codex",
    stdout: "v1",
    stderr: "",
  }));
  vi.mocked(findAgentHomes).mockResolvedValueOnce([
    { home: "", asked: true, current: true },
    { home: pool, asked: false, current: false },
  ]);
  const lists: Record<string, ServerList> = {
    "": { names: new Set(), servers: [] },
    [pool]: { names: new Set(), servers: [] },
  };
  vi.mocked(listServers).mockImplementation(async (_a, _u, home) => structuredClone(lists[home!]!));
  vi.mocked(addServer).mockImplementation(async (_agent, name, url, home) => {
    lists[home!]!.servers.push({ name, url, kind: "manual", needsSignIn: true });
  });
  // The first sign-in finishes; the pool's does not.
  vi.mocked(signInToServer).mockImplementation(async (_agent, _name, home) => home === "");
  vi.mocked(confirm).mockResolvedValue(false);
  const streams = [process.stdin, process.stdout];
  const previous = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, "isTTY"));
  for (const stream of streams)
    Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
  const variable = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    await cmdSetup({ endpoint, json: false } as Context, []);
    expect(vi.mocked(signInToServer).mock.calls).toEqual([
      ["claude", "glassray", ""],
      ["claude", "glassray", pool],
    ]);
    const lines = vi.mocked(card).mock.calls.at(-1)![0].join("\n");
    expect(lines).toContain("Claude Code (default)");
    expect(lines).toContain("Claude Code (/home/me/.claude-pool)");
    expect(lines).toContain("CLAUDE_CONFIG_DIR=/home/me/.claude-pool claude mcp login glassray");
    expect(lines).not.toContain("Sign in with claude mcp login glassray");
  } finally {
    if (variable !== undefined) process.env.CLAUDE_CONFIG_DIR = variable;
    streams.forEach((stream, i) => {
      const descriptor = previous[i];
      if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
      else Reflect.deleteProperty(stream, "isTTY");
    });
  }
});

it("drops a removed repo connection from the agent's other configuration directories too", async () => {
  vi.clearAllMocks();
  const { setupMenu } = await import("../lib/setup-menu.js");
  const streams = [process.stdin, process.stdout, process.stderr];
  const descriptors = streams.map((s) => Object.getOwnPropertyDescriptor(s, "isTTY"));
  streams.forEach((s) => Object.defineProperty(s, "isTTY", { value: true, configurable: true }));
  const endpoint = "https://app.glassray.ai";
  const pool = "/home/me/.claude-pool";
  const shared = {
    name: "glassray",
    url: endpoint + "/api/public/mcp",
    needsSignIn: true,
    kind: "manual" as const,
    scope: "project" as const,
  };
  let removed = false;
  vi.mocked(runAgent).mockImplementation(async (agent) => ({
    ok: agent === "claude",
    missing: agent === "codex",
    stdout: "1",
    stderr: "",
  }));
  vi.mocked(findAgentHomes).mockResolvedValueOnce([
    { home: "", asked: true, current: true },
    { home: pool, asked: false, current: false },
  ]);
  vi.mocked(listServers).mockImplementation(async () =>
    removed
      ? { servers: [], names: new Set() }
      : { servers: [structuredClone(shared)], names: new Set(["glassray"]) },
  );
  vi.mocked(removeServer).mockImplementation(async () => {
    removed = true;
  });
  vi.mocked(setupMenu)
    .mockResolvedValueOnce(2) // Remove a connection (after Add, Finish sign-in)
    .mockResolvedValueOnce(0) // the default directory's entry
    .mockResolvedValueOnce(0) // Remove
    .mockResolvedValueOnce("esc");
  try {
    await cmdSetup({ endpoint, json: false } as Context, []).catch(() => {});
    const menus = vi.mocked(setupMenu).mock.calls.map(([menu]) => menu);
    expect(menus[1]?.choices).toHaveLength(2);
    expect(removeServer).toHaveBeenCalledTimes(1);
    // Both directories are reread straight after the removal (the first two reads are the inventory).
    expect(
      vi
        .mocked(listServers)
        .mock.calls.slice(2, 4)
        .map((call) => call[2]),
    ).toEqual(["", pool]);
    expect(menus[3]?.choices).toEqual(["Connect Glassray"]);
  } finally {
    streams.forEach((s, i) => {
      if (descriptors[i]) Object.defineProperty(s, "isTTY", descriptors[i]!);
      else Reflect.deleteProperty(s, "isTTY");
    });
  }
});
