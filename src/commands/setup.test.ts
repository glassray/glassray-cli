import { describe, expect, it } from "vitest";
import { PLUGIN_SERVER_NAME, type GlassrayServer } from "../lib/claude-code.js";
import { defaultPinnedName, pluginActionFor, signInTargetFor } from "./setup.js";

/** The production MCP endpoint. */
const MCP_URL = "https://app.glassray.ai/api/public/mcp";
/** The plugin's own server. */
const PLUGIN: GlassrayServer = { name: PLUGIN_SERVER_NAME, url: MCP_URL, kind: "plugin" };
/** A server someone added by hand with the same URL. */
const MANUAL: GlassrayServer = { name: "glassray-aai", url: MCP_URL, kind: "manual" };
/** A server pinned to another organization. */
const PINNED: GlassrayServer = {
  name: "glassray-acme",
  url: `${MCP_URL}?org=org_01ABC`,
  kind: "pinned",
  organizationId: "org_01ABC",
};

describe("pluginActionFor", () => {
  it("installs a missing plugin and updates one that is there", () => {
    const missing = { installed: false, enabled: false, version: null };
    const present = { installed: true, enabled: true, version: "0.3.3" };
    expect(pluginActionFor({ plugin: missing, servers: [] })).toBe("install");
    expect(pluginActionFor({ plugin: present, servers: [PLUGIN] })).toBe("update");
  });
});

describe("signInTargetFor", () => {
  it("points at the plugin's server when nothing hides it", () => {
    expect(signInTargetFor([PLUGIN])).toEqual({ name: PLUGIN_SERVER_NAME, hidesPluginServer: false });
    // A pinned server has a different URL, so the plugin's stays listed.
    expect(signInTargetFor([PLUGIN, PINNED])).toEqual({
      name: PLUGIN_SERVER_NAME,
      hidesPluginServer: false,
    });
  });

  it("points at a hand-added server with the plugin's URL, which Claude Code shows instead", () => {
    expect(signInTargetFor([MANUAL])).toEqual({ name: "glassray-aai", hidesPluginServer: true });
    expect(signInTargetFor([MANUAL, PINNED])).toEqual({ name: "glassray-aai", hidesPluginServer: true });
  });
});

describe("defaultPinnedName", () => {
  it("names a pinned server after the end of the organization id", () => {
    expect(defaultPinnedName("org_01HV8KABCDEF")).toBe("glassray-abcdef");
  });
});
