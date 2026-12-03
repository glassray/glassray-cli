import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../lib/context.js";

vi.mock("../lib/prompt.js", () => ({ confirm: vi.fn(), pick: vi.fn(), prompt: vi.fn() }));
vi.mock("../lib/device-auth.js", () => ({ runDeviceAuth: vi.fn() }));
vi.mock("../lib/http.js", () => ({
  getConfig: vi.fn(),
  getOrgs: vi.fn(),
  orgListSupport: vi.fn(),
}));
const { confirm, pick, prompt } = await import("../lib/prompt.js");
const { runDeviceAuth } = await import("../lib/device-auth.js");
const { getConfig, getOrgs, orgListSupport } = await import("../lib/http.js");
const { choosePinnedServer } = await import("./setup.js");

const empty = { servers: [], names: new Set<string>() };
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

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  vi.mocked(confirm).mockResolvedValue(true);
  vi.mocked(orgListSupport).mockResolvedValue("yes");
  vi.mocked(getConfig).mockResolvedValue({ clientId: "client_1" } as never);
  vi.mocked(runDeviceAuth).mockResolvedValue({ accessToken: "tok" } as never);
  vi.mocked(getOrgs).mockResolvedValue(ORGS);
  typed("");
});

/**
 * What the person types at a free-text question. The name question carries its
 * suggestion as the default, and Enter keeps it; `name` types another name there.
 */
const typed = (orgId: string, name?: string): void => {
  vi.mocked(prompt).mockImplementation(async (_question, suggestion) =>
    suggestion === undefined ? orgId : (name ?? suggestion),
  );
};

describe("setup: a second server for another organization", () => {
  it("suggests a server name for the selected organization", async () => {
    vi.mocked(pick).mockResolvedValue(1);
    const result = await choosePinnedServer(ctx, [empty], ASK);
    expect(result).toMatchObject({ name: "glassray-beta-corp", organizationId: "org_01BBBBBB" });
    // The picker had no default, and the sign-in was the list-only kind.
    expect(vi.mocked(pick).mock.calls[0]?.[2]).toBeNull();
    expect(runDeviceAuth).toHaveBeenCalledWith(expect.anything(), { purpose: "list-orgs" });
    expect(getOrgs).toHaveBeenCalledWith("https://app.glassray.ai", "tok");
  });

  it("adds nothing when the person says no, picks none, or is not at a terminal", async () => {
    vi.mocked(confirm).mockResolvedValue(false);
    expect(await choosePinnedServer(ctx, [empty], ASK)).toBeNull();
    expect(orgListSupport).not.toHaveBeenCalled();

    vi.mocked(confirm).mockResolvedValue(true);
    vi.mocked(pick).mockResolvedValue(3); // two organizations, "another one", then "none"
    expect(await choosePinnedServer(ctx, [empty], ASK)).toBeNull();

    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    expect(await choosePinnedServer(ctx, [empty], ASK)).toBeNull();
    expect(await choosePinnedServer(ctx, [empty], { ...ASK, yes: true })).toBeNull();
  });

  it("asks for the id, with no sign-in, on a deployment that cannot list organizations", async () => {
    vi.mocked(orgListSupport).mockResolvedValue("no");
    typed("org_01CCCCCC");
    const result = await choosePinnedServer(ctx, [empty], ASK);
    expect(runDeviceAuth).not.toHaveBeenCalled();
    expect(result).toMatchObject({ name: "glassray-cccccc", organizationId: "org_01CCCCCC" });
  });

  it("asks for the id with --no-login, without asking the deployment or opening a browser", async () => {
    typed("org_01CCCCCC");
    await choosePinnedServer(ctx, [empty], { ...ASK, noLogin: true });
    expect(orgListSupport).not.toHaveBeenCalled();
    expect(runDeviceAuth).not.toHaveBeenCalled();
  });

  it("falls back to the id when the sign-in fails, and adds nothing when the person then types none", async () => {
    vi.mocked(runDeviceAuth).mockRejectedValue(new Error("device code expired before approval"));
    typed("org_01CCCCCC");
    expect(await choosePinnedServer(ctx, [empty], ASK)).toMatchObject({
      organizationId: "org_01CCCCCC",
    });
    expect(pick).not.toHaveBeenCalled();

    typed("none");
    expect(await choosePinnedServer(ctx, [empty], ASK)).toBeNull();
  });

  it("falls back to the id when the server's answer is not a list of organizations", async () => {
    vi.mocked(getOrgs).mockResolvedValue({});
    typed("org_01CCCCCC");
    expect(await choosePinnedServer(ctx, [empty], ASK)).toMatchObject({
      organizationId: "org_01CCCCCC",
    });
  });

  it("reuses an existing pin's alias when a second agent needs it", async () => {
    vi.mocked(pick).mockResolvedValue(0);
    const server = {
      name: "my-acme",
      url: "https://app.glassray.ai/api/public/mcp?org=org_01AAAAAA",
      organizationId: "org_01AAAAAA",
      kind: "pinned" as const,
      needsSignIn: false,
    };
    const populated = { names: new Set([server.name]), servers: [server] };
    expect(await choosePinnedServer(ctx, [populated, empty], ASK)).toMatchObject({
      name: "my-acme",
    });
    expect(prompt).toHaveBeenCalledWith(expect.any(String), "my-acme");
  });

  it("offers the name made from the organization, and takes another one typed instead", async () => {
    vi.mocked(pick).mockResolvedValue(1);
    await choosePinnedServer(ctx, [empty], ASK);
    expect(vi.mocked(prompt).mock.calls.at(-1)?.[1]).toBe("glassray-beta-corp");

    typed("", "glassray-vera");
    expect(await choosePinnedServer(ctx, [empty], ASK)).toMatchObject({ name: "glassray-vera" });
  });

  it("with --org asks nothing and adds that organization's server", async () => {
    const result = await choosePinnedServer(ctx, [empty], { ...ASK, org: "org_01CCCCCC" });
    expect(confirm).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(result).toMatchObject({ name: "glassray-cccccc" });
  });
});
