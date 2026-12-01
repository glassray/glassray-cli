import { describe, expect, it } from "vitest";
import {
  isOrgId,
  isValidServerName,
  parseMcpList,
  parsePluginList,
  pinnedServerUrl,
  quoteForCmd,
} from "./claude-code.js";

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
    expect(parseMcpList(output, MCP_URL)).toEqual([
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
    const output = "glassray-aai: https://app.glassray.ai/api/public/mcp (HTTP) - ! Needs authentication";
    expect(parseMcpList(output, MCP_URL)).toEqual([
      { name: "glassray-aai", url: MCP_URL, kind: "manual", needsSignIn: true },
    ]);
  });

  it("treats an org parameter that is not an organization id as a manual server", () => {
    const output = "weird: https://app.glassray.ai/api/public/mcp?org=acme (HTTP) - ✔ Connected";
    expect(parseMcpList(output, MCP_URL)[0]?.kind).toBe("manual");
  });

  it("matches the endpoint it was asked about, not another deployment", () => {
    const output = "glassray: https://app.glassray.ai/api/public/mcp (HTTP) - ✔ Connected";
    expect(parseMcpList(output, "http://localhost:3000/api/public/mcp")).toEqual([]);
  });
});

describe("parsePluginList", () => {
  it("reads the Glassray plugin's version and enabled state", () => {
    const json = JSON.stringify([
      { id: "codex@openai-codex", version: "1.0.6", enabled: true },
      { id: "glassray@glassray-skills", version: "0.3.3", enabled: true },
    ]);
    expect(parsePluginList(json)).toEqual({ installed: true, enabled: true, version: "0.3.3" });
  });

  it("reports a disabled plugin as installed but not enabled", () => {
    const json = JSON.stringify([{ id: "glassray@glassray-skills", version: "0.3.3", enabled: false }]);
    expect(parsePluginList(json)).toEqual({ installed: true, enabled: false, version: "0.3.3" });
  });

  it("ignores an install that belongs to another project", () => {
    const elsewhere = { id: "glassray@glassray-skills", version: "0.3.3", enabled: true, scope: "project", projectEnabled: false };
    expect(parsePluginList(JSON.stringify([elsewhere])).installed).toBe(false);
    // The same install, enabled in this project, counts.
    expect(parsePluginList(JSON.stringify([{ ...elsewhere, projectEnabled: true }])).installed).toBe(true);
    // A user-scope install after a foreign project-scope one is found.
    const user = { ...elsewhere, scope: "user" };
    expect(parsePluginList(JSON.stringify([elsewhere, user])).installed).toBe(true);
  });

  it("counts a missing plugin or unreadable output as not installed", () => {
    const absent = { installed: false, enabled: false, version: null };
    expect(parsePluginList("[]")).toEqual(absent);
    expect(parsePluginList("not json")).toEqual(absent);
    expect(parsePluginList("{}")).toEqual(absent);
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
