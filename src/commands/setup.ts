/** Register Glassray's HTTP MCP server with each installed coding agent. */
import { agentLabel, runAgent, signInToServer, type Agent } from "../lib/agent-process.js";
import {
  addServer,
  isOrgId,
  isValidServerName,
  listServers,
  pinnedServerUrl,
  type GlassrayServer,
  type ServerList,
} from "../lib/agent-mcp.js";
import { DEFAULT_ENDPOINT } from "../lib/config.js";
import { boolFlag, parseCommand, strFlag, type Context } from "../lib/context.js";
import { CliError } from "../lib/errors.js";
import { runDeviceAuth } from "../lib/device-auth.js";
import { getConfig, getOrgs, orgListSupport } from "../lib/http.js";
import { confirm, pick, prompt } from "../lib/prompt.js";
import {
  banner,
  bold,
  card,
  detail,
  dim,
  info,
  PALETTE,
  paint,
  printData,
  spinner,
  success,
  warn,
} from "../lib/ui.js";

/** What to say to the coding agent to start the tracing skill. */
export const TRACING_PROMPT = "Set up Glassray tracing for this repo.";

/** The five things people come to Glassray for, each with a sentence to ask the coding agent. */
export const FIRST_ASKS: ReadonlyArray<{ when: string; prompt: string }> = [
  { when: "Set up tracing", prompt: TRACING_PROMPT },
  {
    when: "Investigate recent issues",
    prompt: "Look at my recent Glassray traces and tell me what goes wrong.",
  },
  { when: "Measure a known issue", prompt: "Build a Glassray evaluator for <the issue>." },
  { when: "Make a fix", prompt: "Fix <the Glassray issue> in this repo." },
  { when: "Check a fix will work", prompt: "Test whether this branch fixes <the Glassray issue>." },
];

/** The width the card is drawn for when the terminal does not say. */
const DEFAULT_COLUMNS = 80;

/**
 * The lines that list what to ask, under a numbered "ask it" step. Label and
 * sentence share a row when the widest row fits in `columns`; otherwise each
 * sentence goes under its label, so nothing wraps mid-sentence.
 */
export const askLines = (
  step: number,
  columns: number,
  style = (text: string) => text,
): string[] => {
  const width = Math.max(...FIRST_ASKS.map((ask) => ask.when.length));
  const indent = "       ";
  const widest =
    Math.max(...FIRST_ASKS.map((ask) => ask.prompt.length)) + indent.length + width + 2;
  const head = `    ${step}. Ask it what you need. For example:`;
  if (widest <= columns) {
    return [
      head,
      ...FIRST_ASKS.map((ask) => `${indent}${dim(ask.when.padEnd(width))}  ${style(ask.prompt)}`),
    ];
  }
  return [
    head,
    ...FIRST_ASKS.flatMap((ask) => [
      `${indent}${dim(ask.when)}`,
      `${indent}  ${style(ask.prompt)}`,
    ]),
  ];
};

/** The path of the MCP endpoint on a Glassray deployment. */
const MCP_PATH = "/api/public/mcp";

/** A name for the server of a deployment other than production: `glassray-` plus its host. */
export const endpointServerName = (endpoint: string): string => {
  const host = new URL(endpoint).hostname.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `glassray-${host || "dev"}`.slice(0, 64);
};

/** A default name for a server pinned to an organization: `glassray-` plus its name when known, else the end of its id. */
export const defaultPinnedName = (organizationId: string, orgName?: string): string => {
  const slug = (orgName ?? "")
    // Accented letters keep their base letter ("Müller" → "muller") instead of becoming a dash.
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  // A one-letter slug says nothing and clashes easily: the id then.
  return `glassray-${slug.length >= 2 ? slug : organizationId.slice(-6).toLowerCase()}`;
};

/** The same name with the end of the organization id added, for when the plain one is taken. */
export const pinnedNameWithId = (name: string, organizationId: string): string =>
  `${name.slice(0, 56)}-${organizationId.slice(-6).toLowerCase()}`;

/** Allocate an automatic alias while leaving every existing setting in place. */
function freeAlias(preferred: string, fallback: string, taken: (name: string) => boolean): string {
  if (!taken(preferred)) return preferred;
  if (!taken(fallback)) return fallback;
  for (let n = 2; ; n++) {
    const suffix = "-" + n;
    const candidate = fallback.slice(0, 64 - suffix.length) + suffix;
    if (!taken(candidate)) return candidate;
  }
}

function plannedBase(list: ServerList, endpoint: string, reservedPin?: string): string {
  const byHost = endpointServerName(endpoint);
  const preferred = endpoint === DEFAULT_ENDPOINT ? "glassray" : byHost;
  return freeAlias(preferred, byHost, (name) => name === reservedPin || list.names.has(name));
}

/** The organizations in a `/setup/orgs` body, or null when the body is not that shape. */
export const parseOrgChoices = (body: unknown): OrgChoice[] | null => {
  const orgs = (body as { orgs?: unknown } | null)?.orgs;
  if (!Array.isArray(orgs)) return null;
  const choices: OrgChoice[] = [];
  for (const org of orgs as Array<{ id?: unknown; name?: unknown }>) {
    if (typeof org?.id !== "string" || !isOrgId(org.id)) return null;
    // No name, or the id standing in for one (the server does that): no name. Control
    // characters are dropped, since the name is printed in the picker as it came.
    const name = typeof org.name === "string" ? org.name.replace(/\p{Cc}/gu, " ").trim() : "";
    choices.push({ id: org.id, name: name === org.id ? "" : name });
  }
  return choices;
};

/** An organization the person can pin a server to. */
export interface OrgChoice {
  id: string;
  name: string;
}

/** One line per organization for the picker: its name, its id, and whether a server is already pinned to it. */
export const orgPickerLabels = (orgs: OrgChoice[], pinnedIds: string[]): string[] =>
  orgs.map(
    (org) =>
      `${org.name || "(no name)"}  (${org.id})${pinnedIds.includes(org.id) ? "  already has a server" : ""}`,
  );

/** Ask for an organization id until the answer looks like one; `none` gives up (null). TTY-only (the caller gates). */
const promptOrgId = async (): Promise<string | null> => {
  for (;;) {
    const answer = await prompt("Organization id (org_…), or none to skip:");
    if (isOrgId(answer)) return answer;
    if (/^(none|skip|n|no)$/i.test(answer)) return null;
    warn("that is not an organization id; it starts with org_");
  }
};

/** Ask for the id, saying where to find it. Used when the organizations cannot be listed. */
const promptOrgIdWithHint = async (): Promise<OrgChoice | null> => {
  detail(
    "The id is in the dashboard: Settings → Connect an agent shows this command with it filled in.",
  );
  const id = await promptOrgId();
  return id === null ? null : { id, name: "" };
};

/**
 * Let the person choose the organization by name. The CLI holds no sign-in of
 * its own (each agent holds its own), so it signs the person in with the
 * device grant just to read their organizations: no key is made or stored. It
 * asks for the id instead, and says where to find it, when the list cannot be
 * had: `--no-login` (no browser), a deployment without the list, or a sign-in
 * that did not finish. Null means the person chose to add nothing. TTY-only
 * (the caller gates).
 */
const chooseOrg = async (
  ctx: Context,
  servers: GlassrayServer[],
  noLogin: boolean,
): Promise<OrgChoice | null> => {
  if (noLogin) return promptOrgIdWithHint();
  // Asked before any sign-in, so nobody signs in for a list that cannot come.
  const asking = spinner("Checking whether your organizations can be listed here");
  const support = await orgListSupport(ctx.endpoint);
  if (support !== "yes") {
    if (support === "no") asking.stop();
    else asking.fail("could not check with Glassray whether your organizations can be listed");
    return promptOrgIdWithHint();
  }
  asking.stop();
  let orgs: OrgChoice[];
  try {
    const config = await getConfig(ctx.endpoint);
    if (!config.clientId) throw new CliError("this deployment has no sign-in for the CLI");
    info("Sign in in your browser so your organizations can be listed here.");
    detail("This only reads the list. Each agent signs in separately to its MCP servers.");
    const grant = await runDeviceAuth(config, { purpose: "list-orgs" });
    const parsed = parseOrgChoices(await getOrgs(ctx.endpoint, grant.accessToken));
    if (!parsed) throw new CliError("the server's answer was not a list of organizations");
    orgs = parsed;
  } catch (err) {
    warn(`could not list your organizations: ${err instanceof Error ? err.message : String(err)}`);
    return promptOrgIdWithHint();
  }
  if (orgs.length === 0) warn("this account is not a member of any Glassray organization yet");
  const pinnedIds = servers.flatMap((s) =>
    s.kind === "pinned" && s.organizationId ? [s.organizationId] : [],
  );
  // No default: an Enter typed while the browser was open must not pick one.
  const chosen = await pick(
    "Which organization is the new server for?",
    [
      ...orgPickerLabels(orgs, pinnedIds),
      "Another one (asks for its id next)",
      "None: do not add a server",
    ],
    null,
  );
  if (chosen < orgs.length) return orgs[chosen]!;
  return chosen === orgs.length ? promptOrgIdWithHint() : null;
};

interface PinnedChoice {
  organizationId: string;
  name: string;
  fixedName: boolean;
}
interface PickerOptions {
  org?: string;
  name?: string;
  yes: boolean;
  noLogin: boolean;
}

/** Pick once, before configuring either agent. A pin in one agent can still be missing in the other. */
export const choosePinnedServer = async (
  ctx: Context,
  lists: ServerList[],
  opts: PickerOptions,
): Promise<PinnedChoice | null> => {
  const servers = lists.flatMap((list) => list.servers);
  let org: OrgChoice;
  if (opts.org) {
    org = { id: opts.org, name: "" };
  } else {
    if (opts.yes || ctx.json || !process.stdin.isTTY || !process.stdout.isTTY) return null;
    if (
      !(await confirm(
        "Add a server for another Glassray organization? New servers are available in every repo.",
      ))
    )
      return null;
    const picked = await chooseOrg(ctx, servers, opts.noLogin);
    if (!picked) return null;
    org = picked;
  }
  const existing = servers.find((server) => server.organizationId === org.id);
  const missing = lists.filter(
    (list) => !list.servers.some((server) => server.organizationId === org.id),
  );
  const occupied = new Set(missing.flatMap((list) => [...list.names]));
  for (const list of missing) {
    if (!list.servers.some((server) => !server.organizationId))
      occupied.add(plannedBase(list, ctx.endpoint));
  }
  const taken = (name: string) => occupied.has(name);
  const alias = existing && isValidServerName(existing.name) ? existing.name : undefined;
  const preferred = alias ?? defaultPinnedName(org.id, org.name);
  const name = opts.name ?? freeAlias(preferred, pinnedNameWithId(preferred, org.id), taken);
  if (!opts.org && missing.length) {
    for (;;) {
      const answer = await prompt("Name for the new server (Enter keeps it):", name);
      if (isValidServerName(answer) && !taken(answer)) {
        return { organizationId: org.id, name: answer, fixedName: answer !== name };
      }
      warn("Choose an unused server name of up to 64 letters, digits, dashes or underscores.");
    }
  }
  return { organizationId: org.id, name, fixedName: opts.name !== undefined };
};

/** Where a server is kept, in a few words; empty when Claude Code did not say. */
export const scopeWords = (scope: GlassrayServer["scope"]): string => {
  switch (scope) {
    case "user":
      return "in every repo";
    case "project":
      return "in this repo only";
    case "local":
      return "in this folder only";
    default:
      return "";
  }
};

/** One line describing a server: which organization it works in, and where it is kept. */
export const describeServer = (server: GlassrayServer): string => {
  const where = scopeWords(server.scope);
  const tail = where ? `; ${where}` : "";
  switch (server.kind) {
    case "plugin":
      return `${server.name}  ${dim(`from the plugin; you choose the organization at sign-in${tail}`)}`;
    case "pinned":
      return `${server.name}  ${dim(`pinned to ${server.organizationId}${tail}`)}`;
    case "manual":
      return `${server.name}  ${dim(`not pinned; its organization is the one you sign in to${tail}`)}`;
  }
};

const cmd = (text: string): string => bold(paint(text, PALETTE.brandBright));

interface FoundAgent {
  agent: Agent;
  version: string;
  list: ServerList;
}
interface AgentResult {
  agent: "claude-code" | "codex";
  agentVersion: string;
  servers: GlassrayServer[];
  added: { name: string; url: string; organizationId: string } | null;
  signIn: string[];
  signedIn: string[];
  confirmed: boolean;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Reuse the same connection under its existing alias. A name alone is never a match. */
async function ensureServer(
  host: FoundAgent,
  url: string,
  preferred: string,
  alternate?: string,
): Promise<GlassrayServer> {
  const { list, agent } = host;
  // listServers already matched this deployment and validated the org query.
  const org = new URL(url).searchParams.get("org") ?? undefined;
  const matching = list.servers.filter((server) => server.organizationId === org);
  const existing = matching.find((server) => server.kind !== "plugin") ?? matching[0];
  if (existing) return existing;
  const name = alternate
    ? freeAlias(preferred, alternate, (candidate) => list.names.has(candidate))
    : preferred;
  if (list.names.has(name))
    throw new CliError(`the server name "${name}" is already in use for another connection`);
  await addServer(agent, name, url);
  const server: GlassrayServer = {
    name,
    url,
    scope: "user",
    needsSignIn: true,
    ...(org ? ({ kind: "pinned", organizationId: org } as const) : { kind: "manual" }),
  };
  list.names.add(name);
  list.servers.push(server);
  success(`${agentLabel(agent)} added ${name}${org ? ` for ${org}` : ""} (in every repo)`);
  return server;
}

async function setupAgent(
  host: FoundAgent,
  mcpUrl: string,
  baseName: string,
  pin: PinnedChoice | null,
  errors: string[],
): Promise<{ result: AgentResult; canStartLogin: boolean }> {
  const { agent, list } = host;
  const label = agentLabel(agent);
  const targets: GlassrayServer[] = [];
  const result: AgentResult = {
    agent: agent === "claude" ? "claude-code" : "codex",
    agentVersion: host.version,
    servers: list.servers,
    added: null,
    signIn: [],
    signedIn: [],
    confirmed: false,
  };
  const errorsBefore = errors.length;
  try {
    targets.push(await ensureServer(host, mcpUrl, baseName));
  } catch (err) {
    errors.push(`${label}: ${message(err)}`);
  }
  if (pin) {
    try {
      const url = pinnedServerUrl(mcpUrl, pin.organizationId);
      const hadPin = list.servers.some((s) => s.organizationId === pin.organizationId);
      const server = await ensureServer(
        host,
        url,
        pin.name,
        pin.fixedName ? undefined : pinnedNameWithId(pin.name, pin.organizationId),
      );
      targets.push(server);
      if (!hadPin) result.added = { name: server.name, url, organizationId: pin.organizationId };
    } catch (err) {
      errors.push(`${label}: ${message(err)}`);
    }
  }
  try {
    const after = await listServers(agent, mcpUrl);
    result.servers = after.servers;
  } catch (err) {
    errors.push(`${label} could not verify its connections: ${message(err)}`);
    // Keep the manual recovery steps, but don't launch OAuth against an alias we couldn't recheck.
    result.signIn = targets.filter((target) => target.needsSignIn).map((target) => target.name);
    return { result, canStartLogin: false };
  }
  for (const target of targets) {
    const server = result.servers.find((s) => s.name === target.name && s.url === target.url);
    if (!server) {
      errors.push(`${label}: ${target.name} is missing from the agent's server list`);
      continue;
    }
    if (server.attention) errors.push(`${label}: ${server.name}. ${server.attention}`);
    if (server.needsSignIn) result.signIn.push(server.name);
  }
  for (const server of result.servers) {
    if (server.kind === "pinned" && server.needsSignIn && !result.signIn.includes(server.name)) {
      result.signIn.push(server.name);
    }
  }
  result.confirmed = errors.length === errorsBefore;
  return { result, canStartLogin: true };
}

export const cmdSetup = async (ctx: Context, args: string[]): Promise<void> => {
  const { values } = parseCommand(args, {
    org: { type: "string" },
    name: { type: "string" },
    yes: { type: "boolean", short: "y" },
    "no-login": { type: "boolean" },
  });
  const org = strFlag(values, "org");
  const name = strFlag(values, "name");
  if (org !== undefined && !isOrgId(org))
    throw new CliError(`--org takes an organization id (org_…), got "${org}"`);
  if (name !== undefined && !org)
    throw new CliError("--name names the server that --org adds; pass --org too");
  if (name !== undefined && !isValidServerName(name))
    throw new CliError(`"${name}" is not a usable server name (letters, digits, - and _ only)`);
  const mcpUrl = ctx.endpoint + MCP_PATH;
  const noLogin = boolFlag(values, "no-login");
  if (!ctx.json) banner("glassray setup", "Connect your coding agents to Glassray.");
  if (ctx.endpoint !== DEFAULT_ENDPOINT) info(`Glassray deployment: ${ctx.endpoint}`);
  const look = spinner("Checking Claude Code and Codex for existing MCP connections");
  const errors: string[] = [];
  const hosts: FoundAgent[] = [];
  const agents = ["claude", "codex"] as const;
  const found = await Promise.allSettled(
    agents.map(async (agent) => {
      const version = await runAgent(agent, ["--version"]);
      if (version.missing) return null;
      if (!version.ok) throw new CliError(`${agent} --version failed`);
      return {
        agent,
        version: version.stdout.trim().split("\n")[0] ?? "",
        list: await listServers(agent, mcpUrl),
      };
    }),
  );
  for (const [i, entry] of found.entries()) {
    if (entry.status === "rejected")
      errors.push(`${agentLabel(agents[i]!)}: ${message(entry.reason)}`);
    else if (entry.value) hosts.push(entry.value);
  }
  look.stop();
  for (const host of hosts) {
    info(
      `${agentLabel(host.agent)} — ${host.list.servers.length ? "current Glassray connections" : "no Glassray connections here"}`,
    );
    for (const server of host.list.servers) detail(describeServer(server));
  }
  if (hosts.some((h) => h.list.servers.length))
    detail(
      "Each connection works in one organization. Ask your agent to switch project inside it.",
    );
  if (!hosts.length && !errors.length)
    errors.push(
      `Claude Code and Codex were not found on PATH. To connect another MCP client, use ${mcpUrl}`,
    );
  const pin = hosts.length
    ? await choosePinnedServer(
        ctx,
        hosts.map((h) => h.list),
        {
          org,
          name,
          yes: boolFlag(values, "yes"),
          noLogin,
        },
      )
    : null;
  const login =
    !noLogin && !ctx.json && process.stdin.isTTY === true && process.stdout.isTTY === true;
  const results: AgentResult[] = [];
  const loginResults: AgentResult[] = [];
  for (const host of hosts) {
    const baseName = plannedBase(host.list, ctx.endpoint, pin?.name);
    const { result, canStartLogin } = await setupAgent(host, mcpUrl, baseName, pin, errors);
    results.push(result);
    if (canStartLogin) loginResults.push(result);
  }
  if (login) {
    for (const result of loginResults) {
      const agent = result.agent === "codex" ? "codex" : "claude";
      for (const name of [...result.signIn]) {
        const server = result.servers.find((item) => item.name === name)!;
        if (
          server.kind === "pinned" &&
          server.organizationId !== pin?.organizationId &&
          (boolFlag(values, "yes") ||
            !(await confirm(`Resume sign-in for ${name} in ${agentLabel(agent)}?`)))
        )
          continue;
        info(`Opening your browser to sign in to ${name} in ${agentLabel(agent)}…`);
        if (await signInToServer(agent, name)) {
          result.signedIn.push(name);
          result.signIn = result.signIn.filter((pending) => pending !== name);
          server.needsSignIn = false;
        } else {
          warn(`Sign-in did not finish for ${name} in ${agentLabel(agent)}.`);
        }
      }
    }
  }
  if (ctx.json) {
    // Expose Claude at the top level for existing scripts. Each agent is also in agents.
    printData({
      agent: null,
      ...results.find((result) => result.agent === "claude-code"),
      mcpUrl,
      agents: results,
      errors,
      prompt: TRACING_PROMPT,
      prompts: FIRST_ASKS,
    });
  } else if (results.length) {
    const lines: string[] = [];
    for (const result of results) {
      const binary = result.agent === "claude-code" ? "claude" : "codex";
      lines.push(`  ${bold(agentLabel(binary))}`);
      for (const server of result.servers) {
        lines.push(`    ${describeServer(server)}`);
        if (server.attention) lines.push(`      ${server.attention}`);
      }
      for (const server of result.signIn)
        lines.push(`    Sign in with ${cmd(`${binary} mcp login ${server}`)}`);
    }
    card([
      ...lines,
      "",
      ...(results.some((result) => result.confirmed)
        ? [
            "    1. Open a new session in your agent after signing in.",
            ...askLines(2, process.stdout.columns ?? DEFAULT_COLUMNS, cmd),
          ]
        : []),
    ]);
  }
  if (errors.length) throw new CliError(errors.join("\n"));
};
