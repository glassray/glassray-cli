import { type Agent, runAgent } from "./agent-process.js";
import { codexConfig } from "./codex-config.js";
import { CliError } from "./errors.js";

export const isOrgId = (value: string): boolean => /^org_[0-9A-Za-z]{1,64}$/.test(value);
export const isValidServerName = (name: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(name);
export const pinnedServerUrl = (mcpUrl: string, org: string): string => {
  const url = new URL(mcpUrl);
  url.searchParams.set("org", org);
  return url.toString();
};

export interface GlassrayServer {
  name: string;
  url: string;
  kind: "plugin" | "pinned" | "manual";
  organizationId?: string;
  projectPin?: string;
  context?: {
    organization?: { id: string; name?: string };
    project: { id: string; name?: string };
  };
  scope?: "user" | "project" | "local";
  needsSignIn: boolean;
  attention?: string;
  /** A few words on why the connection is not working, for the setup screen. */
  problem?: string;
}
export interface ServerList {
  servers: GlassrayServer[];
  names: Set<string>;
}

/** Only reuse the requested endpoint, either bare or pinned to one valid org. */
function glassrayServer(
  name: string,
  raw: string,
  mcpUrl: string,
  needsSignIn: boolean,
): GlassrayServer | undefined {
  let address: URL;
  try {
    address = new URL(raw);
  } catch {
    return;
  }
  const org = address.searchParams.get("org");
  if (org !== null && (!isOrgId(org) || address.searchParams.getAll("org").length !== 1)) return;
  address.searchParams.delete("org");
  if (address.href.replace(/\/$/, "") !== new URL(mcpUrl).href.replace(/\/$/, "")) return;
  if (org) return { name, url: raw, kind: "pinned", organizationId: org, needsSignIn };
  return { name, url: raw, kind: name.startsWith("plugin:") ? "plugin" : "manual", needsSignIn };
}

export const parseMcpList = (output: string, mcpUrl: string): ServerList => {
  const servers: GlassrayServer[] = [];
  const names = new Set<string>();
  for (const line of output.split("\n")) {
    // Claude prints a missing ${VAR} under the server, e.g. "└ [Warning] [glassray] …: Missing environment variables: X".
    const unset = /^\s*└.*\[([^\]\s]+)\].*Missing environment variables?:\s*(.+)$/.exec(line);
    if (unset) {
      const server = servers.find((s) => s.name === unset[1]);
      const vars = unset[2]!.trim();
      if (server) server.problem = `${vars} ${vars.includes(",") ? "are" : "is"} not set`;
      continue;
    }
    const entry = /^([^\s]+): (.+)$/.exec(line.trim());
    if (!entry) continue;
    const name = entry[1]!;
    names.add(name); // Includes other HTTP endpoints and stdio servers.
    const http = /^(https?:\/\/\S+) \(HTTP\)(.*)$/.exec(entry[2]!);
    if (!http) continue;
    const server = glassrayServer(name, http[1]!, mcpUrl, /needs authentication/i.test(http[2]!));
    if (!server) continue;
    const status = http[2]!;
    if (/pending approval/i.test(status)) {
      server.attention = "Approve this server in Claude Code, then rerun setup.";
      server.problem = "waiting for approval";
    } else if (/disabled/i.test(status)) {
      server.attention = "Enable this server in Claude Code, then rerun setup.";
      server.problem = "turned off";
    } else if (!server.needsSignIn && !/[-✔✓]\s*Connected\s*$/i.test(status)) {
      server.attention =
        "Claude Code could not confirm the connection. Check it with /mcp, then rerun setup.";
      server.problem = /\b401\b|rejected the configured Authorization/i.test(status)
        ? "its saved key was rejected"
        : /failed to connect/i.test(status)
          ? "can't connect"
          : "not confirmed";
    }
    servers.push(server);
  }
  return { servers, names };
};

export const parseServerScope = (output: string): GlassrayServer["scope"] => {
  const word = /^\s*Scope:\s*(User|Project|Local)\b/im.exec(output)?.[1]?.toLowerCase();
  return word === "user" || word === "project" || word === "local" ? word : undefined;
};

export const parseCodexList = (output: string, mcpUrl: string): ServerList => {
  const rows: unknown = JSON.parse(output);
  if (!Array.isArray(rows)) throw new CliError("Codex returned an unreadable server list");
  const servers: GlassrayServer[] = [];
  const names = new Set<string>();
  for (const row of rows) {
    if (typeof row?.name !== "string") throw new CliError("Codex returned an unnamed server");
    names.add(row.name); // Disabled and unrelated names must also be protected.
    if (row.enabled === false || typeof row.transport?.url !== "string") continue;
    const server = glassrayServer(
      row.name,
      row.transport.url,
      mcpUrl,
      row.auth_status === "not_logged_in",
    );
    if (!server) continue;
    if (!server.needsSignIn && !["o_auth", "oauth", "bearer_token"].includes(row.auth_status)) {
      server.attention =
        "Codex could not confirm authentication. Check the server in /mcp, then rerun setup.";
      server.problem = "sign-in not confirmed";
    }
    const headers = row.transport.http_headers;
    if (headers && typeof headers === "object") {
      const pin = Object.entries(headers).find(
        ([k]) => k.toLowerCase() === "x-glassray-project-id",
      )?.[1];
      if (typeof pin === "string" && /^proj_[a-zA-Z0-9]+$/.test(pin)) server.projectPin = pin;
    }
    servers.push(server);
  }
  return { servers, names };
};

/** `home` is one of the agent's configuration directories (see `agentEnv`). */
export const listServers = async (
  agent: Agent,
  mcpUrl: string,
  home?: string,
): Promise<ServerList> => {
  const args = agent === "claude" ? ["mcp", "list"] : ["mcp", "list", "--json"];
  const result = await runAgent(agent, args, home);
  if (!result.ok)
    throw new CliError(
      `${agent} ${args.join(" ")} failed; check the agent's configuration and rerun setup`,
    );
  if (agent === "codex") {
    const list = parseCodexList(result.stdout, mcpUrl);
    if (list.servers.length) {
      const config = await codexConfig(undefined, home);
      await Promise.all(
        list.servers.map(async (server) => {
          const source = config.origins[`mcp_servers.${server.name}.url`]?.name;
          if (source?.type === "user" && !source.profile) server.scope = "user";
          if (source?.type === "project") server.scope = "project";
          if (server.needsSignIn || Object.hasOwn(config.config.mcp_servers ?? {}, server.name))
            return;
          const got = await runAgent("codex", ["mcp", "get", server.name, "--json"], home);
          if (!got.ok) return;
          try {
            const entry = JSON.parse(got.stdout);
            if (
              entry.name === server.name &&
              entry.enabled === true &&
              entry.transport?.url === server.url &&
              entry.transport.type === "streamable_http" &&
              Object.entries(entry.transport).every(
                ([key, value]) => ["type", "url"].includes(key) || value == null,
              ) &&
              (!entry.enabled_tools || entry.enabled_tools.includes("list_projects")) &&
              !entry.disabled_tools?.includes("list_projects")
            )
              server.kind = "plugin";
          } catch {
            /* Older clients may not describe plugin transport settings. */
          }
        }),
      );
    }
    return list;
  }
  const list = parseMcpList(result.stdout, mcpUrl);
  await Promise.all(
    list.servers.map(async (server) => {
      const got = await runAgent("claude", ["mcp", "get", server.name], home);
      if (got.ok) {
        server.scope = parseServerScope(got.stdout);
        const pin = /^\s*X-Glassray-Project-Id:\s*(proj_[a-zA-Z0-9]+)[ \t]*$/im.exec(
          got.stdout,
        )?.[1];
        if (pin) server.projectPin = pin;
      }
    }),
  );
  return list;
};

export const addServer = async (
  agent: Agent,
  name: string,
  url: string,
  home?: string,
): Promise<void> => {
  if (agent === "codex") {
    await codexConfig({ name, url }, home);
  } else {
    const added = await runAgent(
      "claude",
      ["mcp", "add", "--transport", "http", "--scope", "user", name, url],
      home,
    );
    if (!added.ok)
      throw new CliError(
        `could not add ${name}: ${(added.stderr || added.stdout).trim().split("\n").at(-1) || "claude mcp add failed"}`,
      );
  }
};

/**
 * Remove a connection from an agent. Claude Code is told the scope so it removes
 * the entry the person picked (a name can exist in more than one scope).
 */
export const removeServer = async (
  agent: Agent,
  server: GlassrayServer,
  home?: string,
): Promise<void> => {
  const args =
    agent === "claude"
      ? ["mcp", "remove", server.name, ...(server.scope ? ["-s", server.scope] : [])]
      : ["mcp", "remove", server.name];
  const removed = await runAgent(agent, args, home);
  if (!removed.ok)
    throw new CliError(
      `could not remove ${server.name}: ${(removed.stderr || removed.stdout).trim().split("\n").at(-1) || `${agent} mcp remove failed`}`,
    );
};
