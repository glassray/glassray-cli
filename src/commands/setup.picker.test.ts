import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../lib/context.js";

/*
 * The second-server flow of `setup`, end to end with everything outside it
 * faked: the question, the check whether organizations can be listed, the
 * browser sign-in, the list, the picker, and Claude Code. What matters is which
 * server gets added, and that nothing is added when the person says no.
 */

vi.mock("../lib/prompt.js", () => ({ confirm: vi.fn(), pick: vi.fn(), prompt: vi.fn() }));
vi.mock("../lib/device-auth.js", () => ({ runDeviceAuth: vi.fn() }));
vi.mock("../lib/http.js", () => ({ getConfig: vi.fn(), getOrgs: vi.fn(), orgListSupport: vi.fn() }));
vi.mock("../lib/claude-code.js", async (original) => ({
  ...(await original<typeof import("../lib/claude-code.js")>()),
  runClaude: vi.fn(),
}));

const { confirm, pick, prompt } = await import("../lib/prompt.js");
const { runDeviceAuth } = await import("../lib/device-auth.js");
const { getConfig, getOrgs, orgListSupport } = await import("../lib/http.js");
const { runClaude } = await import("../lib/claude-code.js");
const { maybeAddPinnedServer } = await import("./setup.js");

/** The production MCP endpoint. */
const MCP_URL = "https://app.glassray.ai/api/public/mcp";
/** A run at a terminal, not in JSON mode. */
const ctx = { endpoint: "https://app.glassray.ai", json: false } as Context;
/** No flags: the person is asked. */
const ASK = { org: undefined, name: undefined, yes: false, noLogin: false };
/** The two organizations the fake server lists. */
const ORGS = {
  orgs: [
    { id: "org_01AAAAAA", name: "Acme", roleSlug: "admin" },
    { id: "org_01BBBBBB", name: "Beta Corp", roleSlug: "member" },
  ],
};

/** The `claude mcp add` calls made, as `[name, url]`. */
const added = (): Array<[string, string]> =>
  vi
    .mocked(runClaude)
    .mock.calls.map(([args]) => args)
    .filter((args) => args[0] === "mcp" && args[1] === "add")
    .map((args) => [args.at(-2)!, args.at(-1)!]);

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.mocked(runClaude).mockResolvedValue({ ok: true, stdout: "", stderr: "", missing: false });
  vi.mocked(confirm).mockResolvedValue(true);
  vi.mocked(orgListSupport).mockResolvedValue("yes");
  vi.mocked(getConfig).mockResolvedValue({ clientId: "client_1" } as never);
  vi.mocked(runDeviceAuth).mockResolvedValue({ accessToken: "tok" } as never);
  vi.mocked(getOrgs).mockResolvedValue(ORGS);
});

describe("setup: a second server for another organization", () => {
  it("adds a server for the organization picked by name, named after it", async () => {
    vi.mocked(pick).mockResolvedValue(1);
    const result = await maybeAddPinnedServer(ctx, MCP_URL, [], ASK);
    expect(result).toMatchObject({ name: "glassray-beta-corp", organizationId: "org_01BBBBBB" });
    expect(added()).toEqual([["glassray-beta-corp", `${MCP_URL}?org=org_01BBBBBB`]]);
    // The picker had no default, and the sign-in was the list-only kind.
    expect(vi.mocked(pick).mock.calls[0]?.[2]).toBeNull();
    expect(runDeviceAuth).toHaveBeenCalledWith(expect.anything(), { purpose: "list-orgs" });
    expect(getOrgs).toHaveBeenCalledWith("https://app.glassray.ai", "tok");
  });

  it("adds nothing when the person says no, picks none, or is not at a terminal", async () => {
    vi.mocked(confirm).mockResolvedValue(false);
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).toBeNull();
    expect(orgListSupport).not.toHaveBeenCalled();

    vi.mocked(confirm).mockResolvedValue(true);
    vi.mocked(pick).mockResolvedValue(3); // two organizations, "another one", then "none"
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).toBeNull();

    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).toBeNull();
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], { ...ASK, yes: true })).toBeNull();
    expect(added()).toEqual([]);
  });

  it("asks for the id, with no sign-in, on a deployment that cannot list organizations", async () => {
    vi.mocked(orgListSupport).mockResolvedValue("no");
    vi.mocked(prompt).mockResolvedValue("org_01CCCCCC");
    const result = await maybeAddPinnedServer(ctx, MCP_URL, [], ASK);
    expect(runDeviceAuth).not.toHaveBeenCalled();
    expect(result).toMatchObject({ name: "glassray-cccccc", organizationId: "org_01CCCCCC" });
  });

  it("asks for the id with --no-login, without asking the deployment or opening a browser", async () => {
    vi.mocked(prompt).mockResolvedValue("org_01CCCCCC");
    await maybeAddPinnedServer(ctx, MCP_URL, [], { ...ASK, noLogin: true });
    expect(orgListSupport).not.toHaveBeenCalled();
    expect(runDeviceAuth).not.toHaveBeenCalled();
    expect(added()).toEqual([["glassray-cccccc", `${MCP_URL}?org=org_01CCCCCC`]]);
  });

  it("falls back to the id when the sign-in fails, and adds nothing when the person then types none", async () => {
    vi.mocked(runDeviceAuth).mockRejectedValue(new Error("device code expired before approval"));
    vi.mocked(prompt).mockResolvedValue("org_01CCCCCC");
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).toMatchObject({
      organizationId: "org_01CCCCCC",
    });
    expect(pick).not.toHaveBeenCalled();

    vi.mocked(prompt).mockResolvedValue("none");
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).toBeNull();
    expect(added()).toHaveLength(1);
  });

  it("falls back to the id when the server's answer is not a list of organizations", async () => {
    vi.mocked(getOrgs).mockResolvedValue({});
    vi.mocked(prompt).mockResolvedValue("org_01CCCCCC");
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).toMatchObject({
      organizationId: "org_01CCCCCC",
    });
  });

  it("adds nothing for an organization that already has a pinned server", async () => {
    vi.mocked(pick).mockResolvedValue(0);
    const servers = [
      {
        name: "glassray-acme",
        url: `${MCP_URL}?org=org_01AAAAAA`,
        kind: "pinned" as const,
        organizationId: "org_01AAAAAA",
        needsSignIn: false,
      },
    ];
    expect(await maybeAddPinnedServer(ctx, MCP_URL, servers, ASK)).toBeNull();
    expect(added()).toEqual([]);
  });

  it("adds the end of the id to a name that is taken, seen or not", async () => {
    // Seen: a server of that name is already in the list.
    vi.mocked(pick).mockResolvedValue(0);
    const taken = [{ name: "glassray-acme", url: MCP_URL, kind: "manual" as const, needsSignIn: false }];
    expect(await maybeAddPinnedServer(ctx, MCP_URL, taken, ASK)).toMatchObject({
      name: "glassray-acme-aaaaaa",
    });

    // Not seen: Claude Code refuses the name, and the next try carries the id.
    vi.mocked(runClaude).mockReset();
    vi.mocked(runClaude)
      .mockResolvedValueOnce({ ok: false, stdout: "", stderr: "already exists", missing: false })
      .mockResolvedValue({ ok: true, stdout: "", stderr: "", missing: false });
    expect(await maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).toMatchObject({
      name: "glassray-acme-aaaaaa",
    });
  });

  it("reports the first failure when Claude Code refuses both names", async () => {
    vi.mocked(pick).mockResolvedValue(0);
    vi.mocked(runClaude).mockResolvedValue({ ok: false, stdout: "", stderr: "config not writable", missing: false });
    await expect(maybeAddPinnedServer(ctx, MCP_URL, [], ASK)).rejects.toThrow(
      /"glassray-acme": config not writable/,
    );
  });

  it("with --org asks nothing and adds that organization's server", async () => {
    const result = await maybeAddPinnedServer(ctx, MCP_URL, [], { ...ASK, org: "org_01CCCCCC" });
    expect(confirm).not.toHaveBeenCalled();
    expect(result).toMatchObject({ name: "glassray-cccccc" });
  });
});
