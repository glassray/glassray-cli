import { describe, expect, it } from "vitest";
import { PLUGIN_SERVER_NAME, type GlassrayServer } from "../lib/claude-code.js";
import {
  defaultPinnedName,
  endpointServerName,
  pluginActionFor,
  signInTargetFor,
} from "./setup.js";

/** The production MCP endpoint. */
const MCP_URL = "https://app.glassray.ai/api/public/mcp";
/** The plugin's own server. */
const PLUGIN: GlassrayServer = {
  name: PLUGIN_SERVER_NAME,
  url: MCP_URL,
  kind: "plugin",
  needsSignIn: true,
};
/** A server someone added by hand with the same URL. */
const MANUAL: GlassrayServer = {
  name: "glassray-aai",
  url: MCP_URL,
  kind: "manual",
  needsSignIn: true,
};
/** A server pinned to another organization. */
const PINNED: GlassrayServer = {
  name: "glassray-acme",
  url: `${MCP_URL}?org=org_01ABC`,
  kind: "pinned",
  organizationId: "org_01ABC",
  needsSignIn: true,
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
    expect(signInTargetFor([PLUGIN], true)).toEqual({ name: PLUGIN_SERVER_NAME, hidesPluginServer: false });
    // A pinned server has a different URL, so the plugin's stays listed.
    expect(signInTargetFor([PLUGIN, PINNED], true)).toEqual({
      name: PLUGIN_SERVER_NAME,
      hidesPluginServer: false,
    });
  });

  it("points at a hand-added server with the plugin's URL, which Claude Code shows instead", () => {
    expect(signInTargetFor([MANUAL], true)).toEqual({ name: "glassray-aai", hidesPluginServer: true });
    expect(signInTargetFor([MANUAL, PINNED], true)).toEqual({
      name: "glassray-aai",
      hidesPluginServer: true,
    });
  });

  it("never points at the plugin's server on another deployment, where it hides nothing", () => {
    // A server added for that deployment, bare or pinned.
    expect(signInTargetFor([MANUAL], false)).toEqual({ name: "glassray-aai", hidesPluginServer: false });
    expect(signInTargetFor([PINNED], false)).toEqual({ name: "glassray-acme", hidesPluginServer: false });
    // None yet: nothing to sign in to.
    expect(signInTargetFor([], false)).toEqual({ name: null, hidesPluginServer: false });
  });
});

describe("endpointServerName", () => {
  it("names a deployment's server after its host", () => {
    expect(endpointServerName("http://localhost:3000")).toBe("glassray-localhost");
    expect(endpointServerName("https://staging.glassray.ai")).toBe("glassray-staging-glassray-ai");
  });
});

describe("defaultPinnedName", () => {
  it("names a pinned server after the end of the organization id", () => {
    expect(defaultPinnedName("org_01HV8KABCDEF")).toBe("glassray-abcdef");
  });
});
