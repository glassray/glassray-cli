/**
 * Talking to the Claude Code CLI (`claude`): is it installed, which Glassray MCP
 * servers does it already have, is the Glassray plugin installed. The parsers
 * are pure (text in, facts out) so they can be tested without the binary; the
 * `run*` helpers shell out.
 *
 * Why the server list matters: Claude Code hides a plugin's MCP server when a
 * hand-added server uses the same URL (whatever its headers). A URL with a
 * different query string is a different server, which is how a second server
 * pinned to another organization (`?org=`) can sit next to the plugin's.
 */
import { spawnSync } from "node:child_process";

/** The marketplace the Glassray plugin is published in (a GitHub repo). */
export const PLUGIN_MARKETPLACE_SOURCE = "glassray/agent-plugin";
/** The marketplace's name once added. */
export const PLUGIN_MARKETPLACE_NAME = "glassray-skills";
/** The plugin's id: `<plugin>@<marketplace>`. */
export const PLUGIN_ID = `glassray@${PLUGIN_MARKETPLACE_NAME}`;
/** The name Claude Code lists the plugin's own MCP server under. */
export const PLUGIN_SERVER_NAME = "plugin:glassray:glassray";
/** The query parameter that pins a server URL to one organization. */
export const ORG_PIN_PARAM = "org";

/** What an organization id looks like (`org_<ulid>`). */
const ORG_ID_PATTERN = /^org_[0-9A-Za-z]{1,64}$/;

/** Whether a string is an organization id. */
export const isOrgId = (value: string): boolean => ORG_ID_PATTERN.test(value);

/** How a Glassray MCP server got into Claude Code. */
export type GlassrayServerKind =
  /** The plugin's own server. */
  | "plugin"
  /** Added by hand (or by this CLI) with `?org=`: we know which organization it is for. */
  | "pinned"
  /** Added by hand with the bare URL: its organization lives in Claude Code's stored sign-in. */
  | "manual";

/** One Glassray MCP server Claude Code knows about. */
export interface GlassrayServer {
  name: string;
  url: string;
  kind: GlassrayServerKind;
  /** The pinned organization id, for `kind: "pinned"`. */
  organizationId?: string;
}

/** One line of `claude mcp list`: `<name>: <url> (HTTP) - <status>`. The name may itself contain colons. */
const MCP_LIST_LINE = /^(.+?): (https?:\/\/\S+) \((?:HTTP|SSE)\)/;

/** Origin + path of a URL, without a trailing slash, query or fragment; null when it is not a URL. */
const endpointOf = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
};

/** The servers in `claude mcp list` output that point at the given Glassray MCP endpoint. */
export const parseMcpList = (output: string, mcpUrl: string): GlassrayServer[] => {
  const target = endpointOf(mcpUrl);
  const servers: GlassrayServer[] = [];
  for (const line of output.split("\n")) {
    const match = MCP_LIST_LINE.exec(line.trim());
    if (!match) continue;
    const name = match[1]!;
    const url = match[2]!;
    if (endpointOf(url) !== target) continue;
    if (name.startsWith("plugin:")) {
      servers.push({ name, url, kind: "plugin" });
      continue;
    }
    const org = new URL(url).searchParams.get(ORG_PIN_PARAM);
    servers.push(
      org && isOrgId(org)
        ? { name, url, kind: "pinned", organizationId: org }
        : { name, url, kind: "manual" },
    );
  }
  return servers;
};

/** Whether the Glassray plugin is installed, and its version. */
export interface PluginState {
  installed: boolean;
  enabled: boolean;
  version: string | null;
}

/** Read the Glassray plugin's state out of `claude plugin list --json`. Unreadable output counts as not installed. */
export const parsePluginList = (json: string): PluginState => {
  const absent: PluginState = { installed: false, enabled: false, version: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return absent;
  }
  if (!Array.isArray(parsed)) return absent;
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    if (rec.id !== PLUGIN_ID) continue;
    return {
      installed: true,
      enabled: rec.enabled !== false,
      version: typeof rec.version === "string" ? rec.version : null,
    };
  }
  return absent;
};

/** The Glassray server URL pinned to one organization. */
export const pinnedServerUrl = (mcpUrl: string, organizationId: string): string => {
  const url = new URL(mcpUrl);
  url.searchParams.set(ORG_PIN_PARAM, organizationId);
  return url.toString();
};

/** A server name Claude Code accepts: letters, digits, `-` and `_`. */
export const isValidServerName = (name: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(name);

/** The outcome of one `claude` invocation. */
export interface ClaudeResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** How long one `claude` call may take. `mcp list` checks every server's health, so it can be slow. */
const CLAUDE_TIMEOUT_MS = 120_000;

/** Run `claude <args>` and capture its output. Never throws: a missing binary is `ok: false`. */
export const runClaude = (args: string[]): ClaudeResult => {
  const result = spawnSync("claude", args, {
    encoding: "utf8",
    timeout: CLAUDE_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    ok: result.error === undefined && result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
};

/** Claude Code's version line, or null when the `claude` binary is not on the PATH. */
export const claudeCodeVersion = (): string | null => {
  const result = runClaude(["--version"]);
  if (!result.ok) return null;
  // `claude --version` prints `2.1.333 (Claude Code)`; keep the number.
  return result.stdout.trim().split("\n")[0]?.split(" ")[0] || "unknown";
};
