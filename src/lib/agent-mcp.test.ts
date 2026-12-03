import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quoteForCmd, windowsAgentOnPath } from "./agent-process.js";
import { describe, expect, it } from "vitest";
import {
  isOrgId,
  isValidServerName,
  parseMcpList,
  parseCodexList,
  parseServerScope,
  pinnedServerUrl,
} from "./agent-mcp.js";

/** The production MCP endpoint. */
const MCP_URL = "https://app.glassray.ai/api/public/mcp";

describe("parseMcpList", () => {
  it("finds the plugin's server, a hand-added one and a pinned one, and skips the rest", () => {
    const output = [
      "Checking MCP server health…",
      "",
      "plugin:glassray:glassray: https://app.glassray.ai/api/public/mcp (HTTP) - ! Needs authentication",
      "glassray-acme: https://app.glassray.ai/api/public/mcp?org=org_01ABC (HTTP) - ✔ Connected",
      "crm: https://crm.glassray.ai/api/mcp (HTTP) - ✔ Connected",
      "supabase: https://mcp.supabase.com/mcp?project_ref=x (HTTP) - ✔ Connected",
      "local-thing: npx -y some-server - ✔ Connected",
    ].join("\n");
    expect(parseMcpList(output, MCP_URL).servers).toEqual([
      { name: "plugin:glassray:glassray", url: MCP_URL, kind: "plugin", needsSignIn: true },
      {
        name: "glassray-acme",
        url: `${MCP_URL}?org=org_01ABC`,
        kind: "pinned",
        organizationId: "org_01ABC",
        needsSignIn: false,
      },
    ]);
  });

  it("calls a bare-URL server manual, since its organization is not in the URL", () => {
    const output =
      "glassray-aai: https://app.glassray.ai/api/public/mcp (HTTP) - ! Needs authentication";
    expect(parseMcpList(output, MCP_URL).servers).toEqual([
      { name: "glassray-aai", url: MCP_URL, kind: "manual", needsSignIn: true },
    ]);
  });

  it("reserves a malformed pin name without reusing it", () => {
    const output = "weird: https://app.glassray.ai/api/public/mcp?org=acme (HTTP) - ✔ Connected";
    expect(parseMcpList(output, MCP_URL)).toEqual({ names: new Set(["weird"]), servers: [] });
  });

  it("matches the endpoint it was asked about, not another deployment", () => {
    const output = "glassray: https://app.glassray.ai/api/public/mcp (HTTP) - ✔ Connected";
    expect(parseMcpList(output, "http://localhost:3000/api/public/mcp").servers).toEqual([]);
  });
});

describe("parseServerScope", () => {
  it("reads the scope line of `claude mcp get`, and gives nothing without one", () => {
    expect(
      parseServerScope("glassray:\n  Scope: User config (available in all your projects)\n"),
    ).toBe("user");
    expect(parseServerScope("  Scope: Local config (private to you in this project)")).toBe(
      "local",
    );
    expect(parseServerScope("  Scope: Project config (shared via .mcp.json)")).toBe("project");
    expect(parseServerScope('No MCP server named "glassray".')).toBeUndefined();
  });
});

describe("pinnedServerUrl", () => {
  it("adds the organization to the server URL", () => {
    expect(pinnedServerUrl(MCP_URL, "org_01ABC")).toBe(`${MCP_URL}?org=org_01ABC`);
  });
});

describe("isOrgId / isValidServerName", () => {
  it("accepts organization ids and plain server names only", () => {
    expect(isOrgId("org_01ABC")).toBe(true);
    expect(isOrgId("acme")).toBe(false);
    expect(isOrgId("org_")).toBe(false);
    expect(isValidServerName("glassray-acme_2")).toBe(true);
    expect(isValidServerName("glassray acme")).toBe(false);
    expect(isValidServerName("plugin:glassray")).toBe(false);
    expect(isValidServerName("")).toBe(false);
  });
});

describe("quoteForCmd", () => {
  it("leaves plain arguments alone and quotes the rest for cmd.exe", () => {
    expect(quoteForCmd("--transport")).toBe("--transport");
    expect(quoteForCmd("glassray-acme")).toBe("glassray-acme");
    expect(quoteForCmd("https://app.glassray.ai/api/public/mcp?org=org_01ABC")).toBe(
      '"https://app.glassray.ai/api/public/mcp?org=org_01ABC"',
    );
    expect(quoteForCmd('a "b" & c')).toBe('"a ""b"" & c"');
  });
});

describe("parseCodexList", () => {
  it("reuses a plugin server listed under its plain name and reserves disabled and unrelated names", () => {
    const transport = { type: "streamable_http", url: MCP_URL };
    const list = parseCodexList(
      JSON.stringify([
        { name: "glassray", enabled: true, transport, auth_status: "not_logged_in" },
        {
          name: "pinned",
          transport: { ...transport, url: MCP_URL + "?org=org_A" },
          auth_status: "o_auth",
        },
        { name: "disabled", transport, enabled: false },
        { name: "other", transport: { type: "stdio", command: "other" } },
      ]),
      MCP_URL,
    );
    expect(list.names).toEqual(new Set(["glassray", "pinned", "disabled", "other"]));
    expect(list.servers.map((s) => [s.name, s.organizationId, s.needsSignIn])).toEqual([
      ["glassray", undefined, true],
      ["pinned", "org_A", false],
    ]);
  });
});

it("reserves SSE aliases and reports Claude connections needing intervention", () => {
  const rows = [
    `old: ${MCP_URL} (SSE) - ✔ Connected`,
    `project: ${MCP_URL} (HTTP) - ⏸ Pending approval`,
    `off: ${MCP_URL} (HTTP) - Disabled`,
    `broken: ${MCP_URL} (HTTP) - Failed to connect`,
  ];
  const list = parseMcpList(rows.join("\n"), MCP_URL);
  expect(list.names.has("old")).toBe(true);
  expect(list.servers.map((s) => s.name)).toEqual(["project", "off", "broken"]);
  expect(list.servers.map((s) => s.attention)).toEqual([
    expect.stringContaining("Approve"),
    expect.stringContaining("Enable"),
    expect.stringContaining("/mcp"),
  ]);
});

it("reports unknown Codex authentication", () => {
  const row = {
    name: "test",
    transport: { type: "streamable_http", url: MCP_URL },
    auth_status: "unknown",
  };
  expect(parseCodexList(JSON.stringify([row]), MCP_URL).servers[0]?.attention).toContain("/mcp");
});

it("detects a Windows CLI shim from PATH and PATHEXT even when the other agent is absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "glassray-path-"));
  try {
    writeFileSync(join(dir, "codex.CMD"), "");
    const path = `"${dir}";${join(dir, "absent")}`;
    expect(windowsAgentOnPath("codex", path, ".EXE;.CMD")).toBe(true);
    expect(windowsAgentOnPath("claude", path, ".EXE;.CMD")).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("says in a few words why a Claude connection is not working", () => {
  const rows = [
    `glassray: ${MCP_URL} (HTTP) - ✘ Failed to connect — Server rejected the configured Authorization header (HTTP 401).`,
    " └ [Warning] [glassray] mcpServers.glassray: Missing environment variables: GLASSRAY_TOKEN",
    `other: ${MCP_URL}?org=org_A (HTTP) - ✘ Failed to connect — Server rejected the configured Authorization header (HTTP 401).`,
    `down: ${MCP_URL}?org=org_B (HTTP) - ✘ Failed to connect`,
  ];
  expect(parseMcpList(rows.join("\n"), MCP_URL).servers.map((s) => s.problem)).toEqual([
    "GLASSRAY_TOKEN is not set",
    "its saved key was rejected",
    "can't connect",
  ]);
});
