/** Register Glassray's HTTP MCP server with each installed coding agent. */
import { agentLabel, runAgent, signInToServer, type Agent } from "../lib/agent-process.js";
import {
  addServer,
  isOrgId,
  isValidServerName,
  listServers,
  pinnedServerUrl,
  removeServer,
  type GlassrayServer,
  type ServerList,
} from "../lib/agent-mcp.js";
import {
  agentCommand,
  DEFAULT_HOME,
  findAgentHomes,
  homeLabel,
  type AgentHome,
} from "../lib/agent-homes.js";
import {
  clearSignIn,
  shellWord,
  signInRunning,
  startSignIn,
} from "../lib/background-sign-in.js";
import { DEFAULT_ENDPOINT } from "../lib/config.js";
import { boolFlag, parseCommand, strFlag, type Context } from "../lib/context.js";
import { CliError, EXIT } from "../lib/errors.js";
import { canOpenBrowser, claudeCodeTooOld, inCi, isCloudSession } from "../lib/requirements.js";
import {
  cloudSessionLines,
  connectedLines,
  endedLines,
  gaveUpLines,
  isWorking,
  needsPersonLines,
  problemLines,
  tooOldLines,
  waitingLines,
  type PendingSignIn,
} from "./setup-output.js";
import { runDeviceAuth } from "../lib/device-auth.js";
import { getConfig, getOrgs, orgListSupport } from "../lib/http.js";
import { loadConnectionContexts, type ConnectionCache } from "../lib/connection-context.js";
import { setupLoading, setupMenu } from "../lib/setup-menu.js";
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
  wizard: boolean,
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
  if (wizard) {
    if (!orgs.length) return promptOrgIdWithHint();
    const connected = (org: OrgChoice) =>
      servers.find((s) => (s.context?.organization?.id ?? s.organizationId) === org.id);
    const selected = await setupMenu({
      title: "Which organization?",
      lines: ["Choose the organization to add."],
      choices: orgs.map((org) => {
        const match = connected(org);
        const duplicate = orgs.some(
          (other) => org.name && other.id !== org.id && other.name === org.name,
        );
        const name = duplicate ? `${org.name} (${org.id})` : org.name || org.id;
        return match ? `${name}  ·  connected as ${match.name}` : name;
      }),
      initial: Math.max(
        0,
        orgs.findIndex((org) => !connected(org)),
      ),
      shortcuts: { i: "use an organization ID", esc: "back" },
    });
    if (selected === "i") return promptOrgIdWithHint();
    return typeof selected === "number" ? orgs[selected]! : null;
  }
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
  reuseAuthenticated?: boolean;
}
interface PickerOptions {
  org?: string;
  name?: string;
  yes: boolean;
  noLogin: boolean;
  wizard?: boolean;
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
      !opts.wizard &&
      !(await confirm(
        "Add a server for another Glassray organization? New servers are available in every repo.",
      ))
    )
      return null;
    const picked = await chooseOrg(ctx, servers, opts.noLogin, !!opts.wizard);
    if (!picked) return null;
    org = picked;
  }
  const matches = (server: GlassrayServer) =>
    server.organizationId === org.id ||
    (!!opts.wizard && server.context?.organization?.id === org.id);
  const existing = servers.find((server) => server.organizationId === org.id);
  const missing = lists.filter((list) => !list.servers.some(matches));
  if (opts.wizard && !missing.length) {
    info(`${org.name || org.id} is already connected.`);
    return null;
  }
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
    info(`Name your ${org.name || org.id} connection`);
    detail("You can use this connection in every repo.");
    for (;;) {
      const answer = await prompt("Connection name (Enter to keep the suggestion)", name);
      if (isValidServerName(answer) && !taken(answer)) {
        return {
          organizationId: org.id,
          name: answer,
          fixedName: answer !== name,
          reuseAuthenticated: opts.wizard,
        };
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

/** Two lines leave room for both names even in a standard 80-column terminal. */
export function connectionLines(
  server: GlassrayServer,
  orgName?: string,
  details = false,
): string[] {
  const org = server.context?.organization;
  const project = server.context?.project;
  const orgId = org?.id ?? server.organizationId;
  const displayOrg = org?.name || orgName || orgId;
  const displayProject = project?.name ?? project?.id ?? server.projectPin;
  const missing = server.needsSignIn ? "sign-in needed" : "unavailable";
  const scope = scopeWords(server.scope);
  const broken = server.attention && !server.context;
  const lines = [
    [server.name, scope].filter(Boolean).join("  ·  "),
    broken
      ? `  Not working: ${server.problem ?? "not confirmed"}`
      : `  Org: ${displayOrg ?? missing}   Project: ${displayProject ?? missing}`,
  ];
  if (details && (orgId || project?.id || server.projectPin)) {
    lines.push("  " + [orgId, project?.id ?? server.projectPin].filter(Boolean).join("   "));
  }
  return lines;
}

const cmd = (text: string): string => bold(paint(text, PALETTE.brandBright));

/** One agent with one of its configuration directories. */
interface FoundAgent {
  agent: Agent;
  /** The configuration directory, or `DEFAULT_HOME`. */
  home: string;
  /** The agent's name, with the directory when the agent has more than one. */
  label: string;
  /** The directory this process runs with: the one the running agent uses. */
  current: boolean;
  version: string;
  list: ServerList;
  contextCache: ConnectionCache;
}
interface AgentResult {
  agent: "claude-code" | "codex";
  /** The configuration directory this entry is for; null is the agent's default. */
  configDir: string | null;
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
  await addServer(agent, name, url, host.home);
  const server: GlassrayServer = {
    name,
    url,
    scope: "user",
    needsSignIn: true,
    ...(org ? ({ kind: "pinned", organizationId: org } as const) : { kind: "manual" }),
  };
  list.names.add(name);
  list.servers.push(server);
  success(`${host.label} added ${name}${org ? ` for ${org}` : ""} (in every repo)`);
  return server;
}

async function setupAgent(
  host: FoundAgent,
  mcpUrl: string,
  baseName: string,
  pin: PinnedChoice | null,
  errors: string[],
  existingOnly = false,
): Promise<{ result: AgentResult; canStartLogin: boolean }> {
  const { agent, list, label } = host;
  const targets: GlassrayServer[] = [];
  const result: AgentResult = {
    agent: agent === "claude" ? "claude-code" : "codex",
    configDir: host.home === DEFAULT_HOME ? null : host.home,
    agentVersion: host.version,
    servers: list.servers,
    added: null,
    signIn: [],
    signedIn: [],
    confirmed: false,
  };
  const errorsBefore = errors.length;
  // With an organization to pin and no plain connection yet, the pinned one is all the agent
  // needs: adding a plain one too would mean two connections and two sign-ins.
  const pinOnly = !!pin && !list.servers.some((s) => !s.organizationId);
  try {
    if (existingOnly) targets.push(...list.servers.filter((s) => s.needsSignIn));
    else if (!pinOnly) targets.push(await ensureServer(host, mcpUrl, baseName));
  } catch (err) {
    errors.push(`${label}: ${message(err)}`);
  }
  if (
    pin &&
    !(
      pin.reuseAuthenticated &&
      list.servers.some((s) => s.context?.organization?.id === pin.organizationId)
    )
  ) {
    try {
      const url = pinnedServerUrl(mcpUrl, pin.organizationId);
      const hadPin = list.servers.some((s) => s.organizationId === pin.organizationId);
      const server = await ensureServer(
        host,
        url,
        pin.name,
        pin.fixedName ? undefined : pinnedNameWithId(pin.name, pin.organizationId),
      );
      if (!targets.includes(server)) targets.push(server);
      if (!hadPin) result.added = { name: server.name, url, organizationId: pin.organizationId };
    } catch (err) {
      errors.push(`${label}: ${message(err)}`);
    }
  }
  try {
    const after = await listServers(agent, mcpUrl, host.home);
    result.servers = after.servers;
    await loadConnectionContexts(agent, result.servers, host.contextCache, host.home);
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

/**
 * How long after it started a run of setup stops waiting for the person to sign
 * in. Counted from the start of the run, not of the wait, so the whole run
 * stays under two minutes, the usual limit on a command an agent runs. What
 * comes after a sign-in (asking the agent for its servers, reading the
 * organization and project) can take another 20 to 30 seconds: a real run that
 * waited 90 seconds took 120 in all, so the wait stops at 70.
 */
const SETUP_BUDGET_MS = 70_000;
/** A sign-in that ends this soon without signing in never opened: there was nothing for a person to do yet. */
const QUICK_END_MS = 8_000;
/** How often setup looks at a sign-in it is waiting for. */
const SIGN_IN_POLL_MS = 1_000;

/** What waiting for one background sign-in came to. */
type BackgroundSignIn =
  /** The person signed in; `server` is the connection as the agent lists it now. */
  | { kind: "signed-in"; server: GlassrayServer }
  /** The sign-in is open and the person has not finished. */
  | { kind: "waiting" }
  /** The sign-in closed or timed out before the person signed in. */
  | { kind: "ended" }
  /** The sign-in cannot be opened from here. */
  | { kind: "needs-person" }
  /** Setup has waited over several runs and it never finished. */
  | { kind: "gave-up" };

/**
 * Sign in to one connection without a terminal: start the agent's sign-in in
 * the background (or find the one an earlier run started), then wait until it
 * ends or `deadline` passes. The agent's own server list says whether the
 * person signed in.
 */
async function signInInBackground(
  host: FoundAgent,
  name: string,
  mcpUrl: string,
  deadline: number,
): Promise<BackgroundSignIn> {
  const key = { agent: host.agent, home: host.home, name };
  // No screen in front of the person (SSH, a container): a page opened here is seen by nobody.
  if (!canOpenBrowser()) return { kind: "needs-person" };
  const start = await startSignIn(key);
  if (start.kind === "unsupported") return { kind: "needs-person" };
  if (start.kind === "too-many") return { kind: "gave-up" };
  for (;;) {
    if (!signInRunning(key)) {
      // Taken before the agent is asked, which can be slow: how long the sign-in itself lasted.
      const lasted = start.kind === "started" ? Date.now() - start.at : Infinity;
      const list = await listServers(host.agent, mcpUrl, host.home).catch(() => null);
      const server = list?.servers.find((item) => item.name === name);
      if (server && !server.needsSignIn) {
        clearSignIn(key);
        return { kind: "signed-in", server };
      }
      // The run count is kept either way, so reruns still add up to a stop.
      return { kind: lasted < QUICK_END_MS ? "needs-person" : "ended" };
    }
    if (Date.now() >= deadline) return { kind: "waiting" };
    await new Promise((resolve) => setTimeout(resolve, SIGN_IN_POLL_MS));
  }
}

/**
 * The command that runs this same setup again, for the output that tells an
 * agent to. The deployment is named whenever it is not simply the default, so
 * the rerun cannot land on another one. An address that carries a user name or
 * password is never printed.
 */
export const rerunCommand = (
  args: string[],
  endpoint: string,
  env: NodeJS.ProcessEnv = process.env,
): string => {
  const base = "npx @glassray/cli@latest setup";
  const named =
    endpoint !== DEFAULT_ENDPOINT || !!env.GLASSRAY_APP_URL || !!env.GLASSRAY_ENDPOINT;
  if (named) {
    try {
      const address = new URL(endpoint);
      if (address.username || address.password) return "the same command as before";
    } catch {
      return "the same command as before";
    }
  }
  // The flag goes first: after a `--` among the arguments it would not be read as one.
  return [base, ...(named ? ["--endpoint", shellWord(endpoint)] : []), ...args.map(shellWord)].join(
    " ",
  );
};

/** The main-menu action that removes a connection. */
const REMOVE_ACTION = "Remove a connection";
/** The main-menu action that leaves setup with the connections as they are. */
const DONE_ACTION = "Done";
/** The main-menu action that connects another organization. */
const ADD_ORG_ACTION = "Add an organization";
/** The main-menu action that signs in connections still waiting for it. */
const SIGN_IN_ACTION = "Finish sign-in";

/**
 * Let the person pick one connection and remove it from its agent, then reread
 * that agent's connections so the main menu shows what is left. A plugin's
 * connection is listed but not removed here: the plugin would add it back.
 */
async function removeConnection(hosts: FoundAgent[], mcpUrl: string): Promise<void> {
  const entries = hosts.flatMap((host) => host.list.servers.map((server) => ({ host, server })));
  const picked = await setupMenu({
    title: "Remove a connection",
    lines: ["Choose the connection to remove."],
    choices: entries.map(({ host, server }) => {
      const where = scopeWords(server.scope);
      const state = server.attention && !server.context ? "not working" : "";
      return [host.label, server.name, where, state].filter(Boolean).join("  ·  ");
    }),
    shortcuts: { esc: "back" },
  });
  if (typeof picked !== "number") return;
  const { host, server } = entries[picked]!;
  const label = host.label;
  if (server.kind === "plugin") {
    await setupMenu({
      title: `${server.name} comes from a plugin`,
      lines: [`Turn off the Glassray plugin in ${label} to remove it.`],
      choices: ["Back"],
      shortcuts: { esc: "back" },
    });
    return;
  }
  const confirmed = await setupMenu({
    title: `Remove ${server.name} from ${label}?`,
    lines:
      server.scope === "project"
        ? ["It is saved in this repo's .mcp.json, which may be shared with your team."]
        : server.scope === "local"
          ? ["It is saved for this folder only."]
          : ["It is saved for every repo."],
    choices: ["Remove", "Cancel"],
    initial: 1,
    shortcuts: { esc: "back" },
  });
  if (confirmed !== 0) return;
  const working = setupLoading("Remove a connection", `Removing ${server.name} from ${label}`);
  /** Leave the loading screen and say what went wrong on a screen of its own. */
  const report = async (title: string, err: unknown): Promise<void> => {
    working.stop();
    await setupMenu({
      title,
      lines: [message(err)],
      choices: ["Back"],
      shortcuts: { esc: "back" },
    });
  };
  try {
    await removeServer(host.agent, server, host.home);
  } catch (err) {
    return report(`Could not remove ${server.name}`, err);
  }
  // A connection saved in the repo is one entry that every configuration of the agent lists.
  const affected =
    server.scope === "project"
      ? [host, ...hosts.filter((other) => other !== host && other.agent === host.agent)]
      : [host];
  // Removed: drop it now, so a failed reread below cannot leave it listed.
  for (const other of affected) {
    other.list.servers = other.list.servers.filter(
      (s) => s !== server && !(other !== host && s.scope === "project" && s.name === server.name),
    );
    if (!other.list.servers.some((s) => s.name === server.name))
      other.list.names.delete(server.name);
  }
  for (const other of affected) {
    try {
      other.list = await listServers(other.agent, mcpUrl, other.home);
      await loadConnectionContexts(
        other.agent,
        other.list.servers,
        other.contextCache,
        other.home,
      );
    } catch (err) {
      return report(`Removed ${server.name}, but could not reread ${other.label}`, err);
    }
  }
  working.stop();
}

export const cmdSetup = async (ctx: Context, args: string[]): Promise<void> => {
  /** When this run began: the wait for a sign-in is cut to fit inside one run. */
  const beganAt = Date.now();
  const { values } = parseCommand(args, {
    org: { type: "string" },
    name: { type: "string" },
    yes: { type: "boolean", short: "y" },
    "no-login": { type: "boolean" },
    "claude-home": { type: "string", multiple: true },
    "codex-home": { type: "string", multiple: true },
  });
  const extraHomes = (flag: string): string[] =>
    [values[flag] ?? []].flat().filter((dir): dir is string => typeof dir === "string");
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
  const wizard =
    !ctx.json &&
    !org &&
    !boolFlag(values, "yes") &&
    process.stdin.isTTY === true &&
    process.stdout.isTTY === true &&
    process.stderr.isTTY === true;
  /** No terminal and no `--json`: a coding agent is the likely reader, so the output is written for one. */
  const forAgent = !ctx.json && !(process.stdin.isTTY === true && process.stdout.isTTY === true);
  /** Whether this run signs in by itself, in the background. A CI job or `--no-login` never opens a browser. */
  const background = forAgent && !noLogin && !inCi();
  const rerun = rerunCommand(args, ctx.endpoint);
  /** End setup with a failure that explains itself: the block on stdout, or one line under `--json`. */
  const stop = (lines: string[], oneLine: string): void => {
    if (ctx.json) throw new CliError(oneLine);
    card(lines);
    process.exitCode = EXIT.FAILURE;
  };
  // Checked before anything is changed, and without the network.
  if (isCloudSession())
    return stop(
      cloudSessionLines(forAgent),
      "this is a Claude Code cloud session, not your computer: run setup in Claude Code on your own computer",
    );
  const agents = ["claude", "codex"] as const;
  const versions = await Promise.all(agents.map((agent) => runAgent(agent, ["--version"])));
  /** The first line an agent's `--version` printed. */
  const versionLine = (i: number): string => versions[i]!.stdout.trim().split("\n")[0] ?? "";
  const old = versions[0]!.ok ? claudeCodeTooOld(versions[0]!.stdout) : null;
  if (old)
    return stop(
      tooOldLines(old, rerun, forAgent),
      `Claude Code here is ${old.found}, and Glassray needs ${old.minimum} or newer. Update Claude Code (\`claude update\`), then run setup again.`,
    );
  if (!ctx.json && !wizard) banner("glassray setup", "Connect your coding agents to Glassray.");
  if (ctx.endpoint !== DEFAULT_ENDPOINT) info(`Glassray deployment: ${ctx.endpoint}`);
  const lookText = "Checking Claude Code and Codex for existing MCP connections";
  const look = wizard ? setupLoading("Set up Glassray", lookText) : spinner(lookText);
  const errors: string[] = [];
  const hosts: FoundAgent[] = [];
  /** Configuration directories that were found but could not be read, and were left alone. */
  const skipped: string[] = [];
  const found = await Promise.allSettled(
    agents.map(async (agent, at) => {
      const version = versions[at]!;
      if (version.missing) return [];
      if (!version.ok) throw new CliError(`${agent} --version failed`);
      const homes: AgentHome[] = await findAgentHomes(agent, {
        extra: extraHomes(`${agent}-home`),
      });
      const several = homes.length > 1;
      const lists = await Promise.allSettled(
        homes.map(({ home }) => listServers(agent, mcpUrl, home)),
      );
      return lists.flatMap((list, i): FoundAgent[] => {
        const { home, asked, current } = homes[i]!;
        const label = agentLabel(agent) + (several ? ` (${homeLabel(home)})` : "");
        if (list.status === "rejected") {
          // A directory the person did not point at must not fail the whole run.
          if (asked) errors.push(`${label}: ${message(list.reason)}`);
          else skipped.push(`${label}: ${message(list.reason)}`);
          return [];
        }
        return [
          {
            agent,
            home,
            label,
            current,
            version: versionLine(at),
            list: list.value,
            contextCache: new Map(),
          },
        ];
      });
    }),
  );
  for (const [i, entry] of found.entries()) {
    if (entry.status === "rejected")
      errors.push(`${agentLabel(agents[i]!)}: ${message(entry.reason)}`);
    else hosts.push(...entry.value);
  }
  if (!ctx.json)
    await Promise.all(
      hosts.map((host) =>
        loadConnectionContexts(host.agent, host.list.servers, host.contextCache, host.home),
      ),
    );
  look.stop();
  if (!ctx.json) for (const line of skipped) warn(`skipped ${line}`);
  const inventory = (details = false) =>
    hosts.flatMap((host) => [
      host.label,
      ...(host.list.servers.length
        ? host.list.servers.flatMap((server) => connectionLines(server, undefined, details))
        : ["  No Glassray server yet."]),
      "",
    ]);
  let hasServers = hosts.some((host) => host.list.servers.length);
  let pin: PinnedChoice | null = null;
  let existingOnly = false;
  const choosePin = () =>
    choosePinnedServer(
      ctx,
      hosts.map((h) => h.list),
      {
        org,
        name,
        wizard,
        yes: boolFlag(values, "yes"),
        noLogin,
      },
    );
  /** The main menu's actions for the connections as they are now. */
  const menuActions = (): string[] => {
    const missingAgents = hosts.filter((h) => !h.list.servers.length).map((h) => h.label);
    const hasPending = hosts.some((h) => h.list.servers.some((s) => s.needsSignIn));
    const actions = [ADD_ORG_ACTION];
    if (missingAgents.length) actions.push("Connect " + missingAgents.join(" and "));
    if (hasPending && !noLogin) actions.push(SIGN_IN_ACTION);
    actions.push(REMOVE_ACTION, DONE_ACTION);
    return actions;
  };
  if (wizard && hosts.length) {
    for (;;) {
      hasServers = hosts.some((host) => host.list.servers.length);
      const actions = menuActions();
      const broken = hosts.some((h) => h.list.servers.some((s) => s.attention && !s.context));
      const pending = actions.indexOf(SIGN_IN_ACTION);
      // Start on what most needs doing: remove a broken connection, finish a sign-in, else done.
      const initial = broken
        ? actions.indexOf(REMOVE_ACTION)
        : pending >= 0
          ? pending
          : actions.indexOf(DONE_ACTION);
      const choice = await setupMenu({
        title: "Set up Glassray",
        lines: hasServers
          ? inventory()
          : [
              `${hosts.map((h) => h.label).join(" and ")} detected.`,
              "You haven’t added a Glassray server yet.",
            ],
        choices: hasServers ? actions : ["Connect Glassray"],
        initial: hasServers ? initial : 0,
        shortcuts: hasServers ? { d: "project details" } : undefined,
      });
      if (choice === "d") {
        await setupMenu({
          title: "Connection details",
          lines: inventory(true),
          choices: ["Back"],
          shortcuts: { esc: "back" },
        });
        continue;
      }
      const action = hasServers && typeof choice === "number" ? actions[choice] : undefined;
      if (action === DONE_ACTION) {
        if (errors.length) throw new CliError(errors.join("\n"));
        info("Your Glassray connections are unchanged.");
        for (const host of hosts)
          for (const server of host.list.servers) {
            if (server.needsSignIn)
              detail(
                `Sign in with ${agentCommand(host.agent, host.home, `mcp login ${server.name}`)}`,
              );
            if (server.attention) detail(`${server.name}: ${server.attention}`);
          }
        return;
      }
      if (action === REMOVE_ACTION) {
        await removeConnection(hosts, mcpUrl);
        continue;
      }
      if (action === ADD_ORG_ACTION) {
        pin = await choosePin();
        if (!pin) continue;
      }
      existingOnly = action === SIGN_IN_ACTION;
      break;
    }
  } else if (!ctx.json) {
    for (const line of inventory()) detail(line);
  }
  if (!hosts.length && !errors.length)
    errors.push(
      `Claude Code and Codex were not found on PATH. To connect another MCP client, use ${mcpUrl}`,
    );
  if (!wizard && hosts.length) pin = await choosePin();
  const login =
    !noLogin && !ctx.json && process.stdin.isTTY === true && process.stdout.isTTY === true;
  const results: AgentResult[] = [];
  const loginResults: AgentResult[] = [];
  const hostOf = new Map<AgentResult, FoundAgent>();
  for (const host of hosts) {
    const baseName = plannedBase(host.list, ctx.endpoint, pin?.name);
    const { result, canStartLogin } = await setupAgent(
      host,
      mcpUrl,
      baseName,
      pin,
      errors,
      existingOnly || (wizard && host.list.servers.length > 0),
    );
    results.push(result);
    hostOf.set(result, host);
    if (canStartLogin) loginResults.push(result);
  }
  if (login) {
    for (const result of loginResults) {
      const { agent, home, label } = hostOf.get(result)!;
      for (const name of [...result.signIn]) {
        const server = result.servers.find((item) => item.name === name)!;
        if (
          server.kind === "pinned" &&
          server.organizationId !== pin?.organizationId &&
          (boolFlag(values, "yes") ||
            !(await confirm(`Resume sign-in for ${name} in ${label}?`)))
        )
          continue;
        if (
          wizard &&
          (await setupMenu({
            title: "Connect your Glassray account",
            lines: [
              `${label}  ·  ${name}`,
              "Choose your organization and project in the browser.",
            ],
            choices: ["Open browser to sign in"],
            shortcuts: { l: "sign in later" },
          })) === "l"
        )
          continue;
        info(`Opening your browser to sign in to ${name} in ${label}…`);
        if (await signInToServer(agent, name, home)) {
          result.signedIn.push(name);
          result.signIn = result.signIn.filter((pending) => pending !== name);
          server.needsSignIn = false;
        } else {
          warn(`Sign-in did not finish for ${name} in ${label}.`);
        }
      }
    }
  }
  /** The sign-in this run is still waiting for, when it did not finish in time. */
  let pending: {
    outcome: "waiting" | "ended" | "needs-person" | "gave-up";
    signIn: PendingSignIn;
  } | null = null;
  if (background) {
    const deadline = beganAt + SETUP_BUDGET_MS;
    // A connection that is signed in has no sign-in to remember, whoever finished it.
    for (const result of results) {
      const host = hostOf.get(result)!;
      for (const server of result.servers)
        if (!server.needsSignIn)
          clearSignIn({ agent: host.agent, home: host.home, name: server.name });
    }
    // One at a time, so the person never has two sign-in pages open at once.
    search: for (const result of loginResults) {
      const host = hostOf.get(result)!;
      for (const name of [...result.signIn]) {
        const server = result.servers.find((item) => item.name === name);
        // A pinned server waiting from an earlier run is not this run's to sign in.
        if (server?.kind === "pinned" && server.organizationId !== pin?.organizationId) continue;
        const outcome = await signInInBackground(host, name, mcpUrl, deadline);
        if (outcome.kind === "signed-in") {
          // Update the connection in place: the others keep the organization and project already read.
          if (server) {
            server.needsSignIn = false;
            if (outcome.server.attention) server.attention = outcome.server.attention;
            else delete server.attention;
            if (outcome.server.problem) server.problem = outcome.server.problem;
            else delete server.problem;
          }
          result.signedIn.push(name);
          result.signIn = result.signIn.filter((waiting) => waiting !== name);
          continue;
        }
        pending = {
          outcome: outcome.kind,
          signIn: {
            label: host.label,
            name,
            command: agentCommand(host.agent, host.home, `mcp login ${shellWord(name)}`),
          },
        };
        break search;
      }
    }
  }
  await Promise.all(
    results.map((result) =>
      loadConnectionContexts(
        hostOf.get(result)!.agent,
        result.servers.filter((server) => result.signedIn.includes(server.name)),
        undefined,
        hostOf.get(result)!.home,
      ),
    ),
  );
  if (ctx.json) {
    // Expose Claude at the top level for existing scripts: the configuration this shell uses.
    // Each agent is also in agents, once per configuration directory.
    printData({
      agent: null,
      ...results.find((result) => result.agent === "claude-code"),
      mcpUrl,
      agents: results,
      skipped,
      errors,
      prompt: TRACING_PROMPT,
      prompts: FIRST_ASKS,
    });
  } else if (background && pending) {
    const lines = {
      waiting: waitingLines,
      ended: endedLines,
      "needs-person": needsPersonLines,
      "gave-up": gaveUpLines,
    };
    card(lines[pending.outcome](pending.signIn, rerun));
  } else if (background && results.length) {
    const agentsNow = results.map((result) => {
      const host = hostOf.get(result)!;
      return {
        label: host.label,
        agentName: agentLabel(host.agent),
        servers: result.servers,
        // The configuration this run's agent uses, as discovery matched it (CODEX_HOME=~/.codex is the default).
        current: host.current,
        start: agentCommand(host.agent, host.home, "").trim(),
      };
    });
    // "Connected" is said only when nothing failed and something works.
    if (!errors.length && agentsNow.some((agent) => agent.servers.some(isWorking))) {
      card(connectedLines(agentsNow, FIRST_ASKS[1]!.prompt, rerun));
    } else {
      card(problemLines(agentsNow, errors));
      process.exitCode = EXIT.FAILURE;
      return;
    }
  } else if (results.length) {
    const lines: string[] = [];
    for (const result of results) {
      const host = hostOf.get(result)!;
      lines.push(`  ${bold(host.label)}`);
      for (const server of result.servers) {
        lines.push(...connectionLines(server).map((line) => `    ${line}`));
        if (server.attention) lines.push(`      ${server.attention}`);
      }
      for (const server of result.signIn)
        lines.push(
          `    Sign in with ${cmd(agentCommand(host.agent, host.home, `mcp login ${server}`))}`,
        );
    }
    card([
      ...lines,
      "",
      ...(results.some((result) => result.confirmed)
        ? [
            "    1. Open a new session in your agent after signing in.",
            ...(wizard
              ? [`    Ask: “${TRACING_PROMPT}”`]
              : askLines(2, process.stdout.columns ?? DEFAULT_COLUMNS, cmd)),
          ]
        : []),
    ]);
  }
  if (errors.length) throw new CliError(errors.join("\n"));
};
