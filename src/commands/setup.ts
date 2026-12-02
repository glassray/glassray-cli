/**
 * `glassray setup` — the installer. It puts Glassray into your coding agent and
 * stops: it installs (or updates) the Glassray plugin in Claude Code, which
 * brings the MCP server and the skills, signs you in to it (Claude Code opens
 * your browser), and prints the sentence that starts tracing setup. Everything after that
 * (creating the trace source, wiring the SDK, checking a trace lands) is the
 * plugin's tracing skill, run by your agent.
 *
 * It writes the server URL only, never a key: sign-in is OAuth, once, in
 * Claude Code's `/mcp`. Keys are for CI (`glassray login`, `glassray token`).
 */
import {
  claudeCodeVersion,
  isOrgId,
  isValidServerName,
  parseMcpList,
  parsePluginList,
  pinnedServerUrl,
  PLUGIN_ID,
  PLUGIN_MARKETPLACE_NAME,
  PLUGIN_MARKETPLACE_SOURCE,
  PLUGIN_SERVER_NAME,
  runClaude,
  signInToServer,
  type GlassrayServer,
  type PluginState,
} from "../lib/claude-code.js";
import { DEFAULT_ENDPOINT } from "../lib/config.js";
import { boolFlag, parseCommand, strFlag, type Context } from "../lib/context.js";
import { CliError } from "../lib/errors.js";
import { runDeviceAuth } from "../lib/device-auth.js";
import { getConfig, getOrgs, orgListSupport } from "../lib/http.js";
import { confirm, pick, prompt } from "../lib/prompt.js";
import {
  banner,
  bold,
  bullet,
  card,
  detail,
  dim,
  GUIDES,
  info,
  link,
  PALETTE,
  paint,
  printData,
  spinner,
  success,
  warn,
} from "../lib/ui.js";

/** What to say to the coding agent to start the plugin's tracing skill. */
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
export const askLines = (step: number, columns: number, style = (text: string) => text): string[] => {
  const width = Math.max(...FIRST_ASKS.map((ask) => ask.when.length));
  const indent = "       ";
  const widest = Math.max(...FIRST_ASKS.map((ask) => ask.prompt.length)) + indent.length + width + 2;
  const head = `    ${step}. Ask it what you need. For example:`;
  if (widest <= columns) {
    return [
      head,
      ...FIRST_ASKS.map((ask) => `${indent}${dim(ask.when.padEnd(width))}  ${style(ask.prompt)}`),
    ];
  }
  return [
    head,
    ...FIRST_ASKS.flatMap((ask) => [`${indent}${dim(ask.when)}`, `${indent}  ${style(ask.prompt)}`]),
  ];
};

/** The path of the MCP endpoint on a Glassray deployment. */
const MCP_PATH = "/api/public/mcp";

/** What Claude Code has before or after setup ran. */
export interface AgentState {
  plugin: PluginState;
  servers: GlassrayServer[];
}

/** What setup does about the plugin. */
export type PluginAction = "install" | "update";

/** Which server the person signs in to first, and why that one. */
export interface SignInTarget {
  /** The server's name in `/mcp`; null when this deployment has no server yet. */
  name: string | null;
  /** True when a hand-added server with the plugin's URL is shown instead of the plugin's own. */
  hidesPluginServer: boolean;
}

/** Install the plugin when it is missing, update it when it is there. */
export const pluginActionFor = (state: AgentState): PluginAction =>
  state.plugin.installed ? "update" : "install";

/**
 * The server to sign in to in `/mcp`, among the servers for the deployment being
 * set up. On production a hand-added server with the bare URL wins, because
 * Claude Code shows it and hides the plugin's; otherwise it is the plugin's own.
 * On any other deployment the plugin's server is not a candidate (it always
 * points at production), so it is a server added for that deployment, or none.
 */
export const signInTargetFor = (servers: GlassrayServer[], onProduction: boolean): SignInTarget => {
  const manual = servers.find((server) => server.kind === "manual");
  if (onProduction) {
    return manual
      ? { name: manual.name, hidesPluginServer: true }
      : { name: PLUGIN_SERVER_NAME, hidesPluginServer: false };
  }
  const own = manual ?? servers.find((server) => server.kind === "pinned");
  return { name: own?.name ?? null, hidesPluginServer: false };
};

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

/** Read what Claude Code has now: the plugin's state and its Glassray servers. */
const readAgentState = async (mcpUrl: string): Promise<AgentState> => {
  const [plugins, servers] = await Promise.all([
    runClaude(["plugin", "list", "--json"]),
    runClaude(["mcp", "list"]),
  ]);
  if (!servers.ok) {
    throw new CliError(
      `\`claude mcp list\` failed: ${servers.stderr.trim() || "no output (it may have timed out)"}`,
    );
  }
  return {
    plugin: parsePluginList(plugins.ok ? plugins.stdout : ""),
    servers: parseMcpList(servers.stdout, mcpUrl),
  };
};

/** The last non-empty line of a command's output, for an error message. */
const lastLine = (text: string): string =>
  text
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "")
    .pop() ?? "no output";

/** Install the plugin: add its marketplace, then the plugin. Throws when the install fails. */
const installPlugin = async (): Promise<void> => {
  // Adding a marketplace that is already there can fail; the install below is the real test.
  await runClaude(["plugin", "marketplace", "add", PLUGIN_MARKETPLACE_SOURCE]);
  const installed = await runClaude(["plugin", "install", PLUGIN_ID]);
  if (!installed.ok) {
    throw new CliError(
      `could not install the Glassray plugin: ${lastLine(installed.stderr || installed.stdout)}`,
      undefined,
      undefined,
      `try it by hand: claude plugin marketplace add ${PLUGIN_MARKETPLACE_SOURCE} && claude plugin install ${PLUGIN_ID}`,
    );
  }
};

/** Update the plugin to its latest version. Returns false when the update could not run (setup carries on). */
const updatePlugin = async (): Promise<boolean> => {
  const refreshed = await runClaude(["plugin", "marketplace", "update", PLUGIN_MARKETPLACE_NAME]);
  const updated = await runClaude(["plugin", "update", PLUGIN_ID]);
  return refreshed.ok && updated.ok;
};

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
    "The id is in the dashboard: Settings → Connect an agent → Claude Code shows this command with it filled in.",
  );
  const id = await promptOrgId();
  return id === null ? null : { id, name: "" };
};

/**
 * Let the person choose the organization by name. The CLI holds no sign-in of
 * its own (Claude Code holds the agent's), so it signs the person in with the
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
    detail("This only reads the list. Claude Code's own sign-in for each server comes after.");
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
    "Which organization is the second server for?",
    [
      ...orgPickerLabels(orgs, pinnedIds),
      "Another one (asks for its id next)",
      "None: do not add a second server",
    ],
    null,
  );
  if (chosen < orgs.length) return orgs[chosen]!;
  return chosen === orgs.length ? promptOrgIdWithHint() : null;
};

/** Add a server for every repo (user scope), by URL only. Returns why it failed, or null. */
const addServer = async (name: string, url: string): Promise<string | null> => {
  const added = await runClaude(["mcp", "add", "--transport", "http", "--scope", "user", name, url]);
  return added.ok ? null : lastLine(added.stderr || added.stdout);
};

/** A server added during this run. */
interface AddedServer {
  name: string;
  url: string;
  organizationId: string;
}

/**
 * Work out whether to add a server pinned to another organization, and add it.
 * `--org` says yes without asking; otherwise an interactive run is asked once.
 * The CLI cannot tell which organization an existing bare-URL server is signed
 * in to (that lives in Claude Code), so it asks and never guesses.
 */
export const maybeAddPinnedServer = async (
  ctx: Context,
  mcpUrl: string,
  servers: GlassrayServer[],
  opts: { org: string | undefined; name: string | undefined; yes: boolean; noLogin: boolean },
): Promise<AddedServer | null> => {
  let organizationId = opts.org;
  let orgName: string | undefined;
  if (organizationId === undefined) {
    if (opts.yes || ctx.json || !process.stdin.isTTY) return null;
    const wanted = await confirm(
      "Do you also work in another Glassray organization and want a second server for it?",
    );
    if (!wanted) return null;
    const chosen = await chooseOrg(ctx, servers, opts.noLogin);
    if (!chosen) return null;
    organizationId = chosen.id;
    orgName = chosen.name || undefined;
  }
  const existing = servers.find(
    (server) => server.kind === "pinned" && server.organizationId === organizationId,
  );
  if (existing) {
    info(`${existing.name} is already pinned to ${orgName ?? organizationId}; nothing to add`);
    return null;
  }
  const url = pinnedServerUrl(mcpUrl, organizationId);
  // A name from the organization's name is not unique (two organizations can share
  // one, and another deployment's server may hold it), so a taken default gets the id added.
  let name = opts.name ?? defaultPinnedName(organizationId, orgName);
  if (opts.name === undefined && servers.some((server) => server.name === name)) {
    name = pinnedNameWithId(name, organizationId);
  }
  const firstName = name;
  let failure = await addServer(name, url);
  // The name may be held by a server this run cannot see (another deployment's): one
  // more try with the id added, unless that is the name that just failed.
  const withId = pinnedNameWithId(defaultPinnedName(organizationId, orgName), organizationId);
  if (failure && opts.name === undefined && orgName !== undefined && withId !== name) {
    const retry = await addServer(withId, url);
    // When both fail, the first failure is the one to report.
    if (retry === null) {
      name = withId;
      failure = null;
    }
  }
  if (failure) throw new CliError(`could not add the server "${firstName}": ${failure}`);
  return { name, url, organizationId };
};

/** Bright command styling, as on the other cards. */
const cmd = (text: string): string => bold(paint(text, PALETTE.brandBright));

/** What to print when Claude Code is not installed: the same result by hand, for other agents. */
const printManualSteps = (mcpUrl: string): void => {
  card([
    `  ${bullet("warn")} Claude Code was not found (no ${cmd("claude")} on your PATH).`,
    ``,
    `  ${bold("Codex")}`,
    `    codex plugin marketplace add ${PLUGIN_MARKETPLACE_SOURCE}`,
    `    codex plugin add ${PLUGIN_ID}`,
    ``,
    `  ${bold("Any other agent")}  ${dim("add this MCP server, then sign in when it asks")}`,
    `    ${mcpUrl}`,
    ``,
    `  Then ask your agent what you need. To start: ${cmd(TRACING_PROMPT)}`,
    `  ${dim("More:")} ${link(GUIDES.mcp)}`,
  ]);
};

/** One line describing a server in the final card. */
const describeServer = (server: GlassrayServer): string => {
  switch (server.kind) {
    case "plugin":
      return `${server.name}  ${dim("the plugin's server; you choose the organization at sign-in")}`;
    case "pinned":
      return `${server.name}  ${dim(`pinned to ${server.organizationId}`)}`;
    case "manual":
      return `${server.name}  ${dim("not pinned; its organization is the one you sign in to")}`;
  }
};

/** The `setup` command. */
export const cmdSetup = async (ctx: Context, args: string[]): Promise<void> => {
  const { values } = parseCommand(args, {
    org: { type: "string" },
    name: { type: "string" },
    yes: { type: "boolean", short: "y" },
    "no-login": { type: "boolean" },
  });
  const org = strFlag(values, "org");
  const name = strFlag(values, "name");
  const yes = boolFlag(values, "yes");
  const noLogin = boolFlag(values, "no-login");
  // Everything that can be refused is refused here, before Claude Code is changed.
  if (org !== undefined && !isOrgId(org)) {
    throw new CliError(`--org takes an organization id (org_…), got "${org}"`);
  }
  if (name !== undefined && org === undefined) {
    throw new CliError("--name names the server that --org adds; pass --org too");
  }
  if (name !== undefined && !isValidServerName(name)) {
    throw new CliError(`"${name}" is not a usable server name (letters, digits, - and _ only)`);
  }
  const mcpUrl = `${ctx.endpoint}${MCP_PATH}`;
  // The plugin's own server always points at production, whatever --endpoint says.
  const onProduction = ctx.endpoint === DEFAULT_ENDPOINT;

  const version = await claudeCodeVersion();
  if (version === null) {
    if (ctx.json) printData({ agent: null, mcpUrl, prompt: TRACING_PROMPT });
    else printManualSteps(mcpUrl);
    throw new CliError("nothing was installed: Claude Code is the agent this command sets up");
  }

  if (!ctx.json) banner("glassray setup", "Put Glassray into your coding agent.");
  const look = spinner("Looking at Claude Code (this checks every MCP server, so it can take a moment)");
  let before: AgentState;
  try {
    before = await readAgentState(mcpUrl);
  } catch (err) {
    look.fail("could not read Claude Code's servers");
    throw err;
  }
  look.succeed(`Claude Code ${version}`);

  // A hand-added server on the plugin's URL: say so before touching anything.
  if (onProduction) {
    for (const server of before.servers.filter((s) => s.kind === "manual")) {
      info(
        `${bold(server.name)} is already a Glassray server here, added by hand. Claude Code shows it in place of the plugin's server.`,
      );
    }
  }

  // The plugin: the MCP server and the skills.
  const action = pluginActionFor(before);
  const work = spinner(
    action === "install" ? "Installing the Glassray plugin" : "Updating the Glassray plugin",
  );
  let updateRan = true;
  try {
    if (action === "install") await installPlugin();
    else updateRan = await updatePlugin();
  } catch (err) {
    work.fail("the Glassray plugin was not installed");
    throw err;
  }
  if (updateRan) {
    work.succeed(action === "install" ? "Glassray plugin installed" : "Glassray plugin up to date");
  } else {
    work.stop();
    warn("could not check for a newer Glassray plugin; the installed one stays");
  }

  const added = await maybeAddPinnedServer(ctx, mcpUrl, before.servers, {
    org,
    name,
    yes,
    noLogin,
  });
  if (added) success(`added ${added.name}, pinned to ${added.organizationId}`);

  // Off production the plugin's server is no use, so this deployment needs one of its own.
  let endpointServer: GlassrayServer | null = null;
  let endpointServerFailure: string | null = null;
  if (!onProduction && before.servers.length === 0 && !added) {
    const serverName = endpointServerName(ctx.endpoint);
    endpointServerFailure = await addServer(serverName, mcpUrl);
    if (!endpointServerFailure) {
      endpointServer = { name: serverName, url: mcpUrl, kind: "manual", needsSignIn: true };
      success(`added ${serverName} for ${ctx.endpoint}`);
    }
  }

  // Read the result back. If that fails, the work above still happened: report it from what we know.
  const recheck = spinner("Checking the result");
  let after: AgentState;
  let confirmed = true;
  try {
    after = await readAgentState(mcpUrl);
    recheck.stop();
  } catch {
    recheck.stop();
    confirmed = false;
    warn("could not read Claude Code's servers again; the list below is what this run knows");
    const known: GlassrayServer[] = [...before.servers];
    if (action === "install" && onProduction && !known.some((s) => s.kind !== "pinned")) {
      known.unshift({ name: PLUGIN_SERVER_NAME, url: mcpUrl, kind: "plugin", needsSignIn: true });
    }
    if (added) {
      known.push({
        name: added.name,
        url: added.url,
        kind: "pinned",
        organizationId: added.organizationId,
        needsSignIn: true,
      });
    }
    if (endpointServer) known.push(endpointServer);
    after = { plugin: { installed: true, enabled: true, version: before.plugin.version }, servers: known };
  }

  const target = signInTargetFor(after.servers, onProduction);
  // Every server this run cares about that nobody has signed in to yet: the main
  // one, and one just added. A server Claude Code already has a sign-in for is left alone.
  const alreadySignedIn = (serverName: string): boolean =>
    after.servers.some((server) => server.name === serverName && !server.needsSignIn);
  const signIn = [target.name, added?.name].filter(
    (value, index, all): value is string =>
      typeof value === "string" && all.indexOf(value) === index && !alreadySignedIn(value),
  );

  // Sign in for them: Claude Code opens the browser and waits. Only with a person
  // at the terminal; a script gets the steps (and the command) instead.
  const signedIn: string[] = [];
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
  if (!noLogin && !ctx.json && interactive) {
    for (const serverName of signIn) {
      info(`Opening your browser to sign in to ${bold(serverName)}…`);
      if (await signInToServer(serverName)) {
        signedIn.push(serverName);
        success(`signed in to ${serverName}`);
      } else {
        warn(`the sign-in to ${serverName} did not finish; you can do it later (see below)`);
      }
    }
  }
  const stillToSignIn = signIn.filter((serverName) => !signedIn.includes(serverName));

  if (ctx.json) {
    printData({
      agent: "claude-code",
      agentVersion: version,
      mcpUrl,
      plugin: { action, version: after.plugin.version, enabled: after.plugin.enabled },
      servers: after.servers,
      added,
      signIn: stillToSignIn,
      signedIn,
      confirmed,
      prompt: TRACING_PROMPT,
      prompts: FIRST_ASKS,
    });
    return;
  }

  const lines: string[] = [
    `  ${bullet("ok")} Glassray plugin ${after.plugin.version ? dim(`v${after.plugin.version}`) : ""}`.trimEnd(),
  ];
  if (after.plugin.installed && !after.plugin.enabled) {
    lines.push(`    ${dim("It is disabled. Turn it on with")} claude plugin enable ${PLUGIN_ID}`);
  }
  if (after.servers.length > 0) {
    lines.push(``, `  ${bold(`Glassray servers in Claude Code${onProduction ? "" : ` for ${ctx.endpoint}`}`)}`);
    for (const server of after.servers) lines.push(`    ${describeServer(server)}`);
  }
  if (target.hidesPluginServer && target.name) {
    lines.push(
      ``,
      `  ${dim(`${target.name} uses the same URL as the plugin's server, so Claude Code lists it`)}`,
      `  ${dim(`and hides ${PLUGIN_SERVER_NAME}. To use the plugin's instead:`)} claude mcp remove ${target.name}`,
    );
  }
  if (!onProduction) {
    lines.push(
      ``,
      `  ${dim(`The plugin's own server (${PLUGIN_SERVER_NAME}) points at ${DEFAULT_ENDPOINT}, not here.`)}`,
    );
  }
  if (!onProduction && target.name === null) {
    lines.push(
      ``,
      `  ${bullet("warn")} No server for ${ctx.endpoint} could be added${endpointServerFailure ? ` (${endpointServerFailure})` : ""}. Add one:`,
      `    claude mcp add --transport http --scope user ${endpointServerName(ctx.endpoint)} ${mcpUrl}`,
    );
  }
  lines.push(``, `  ${bold("Next")}`);
  if (stillToSignIn.length === 0 && target.name !== null) {
    // Signed in, now or on an earlier run: nothing left but to use it.
    lines.push(
      `    1. Open Claude Code ${dim("(restart it if it is running)")}`,
      ...askLines(2, process.stdout.columns ?? DEFAULT_COLUMNS, cmd),
    );
  } else {
    const selectWhat =
      stillToSignIn.length === 0
        ? cmd("the server you added")
        : stillToSignIn.map((serverName) => cmd(serverName)).join(" and ");
    lines.push(
      `    1. Open Claude Code ${dim("(restart it if it is running)")} and run ${cmd("/mcp")}`,
      `    2. Select ${selectWhat} and sign in ${dim(stillToSignIn.length > 1 ? "(once for each, in your browser)" : "(once, in your browser)")}`,
    );
    for (const serverName of stillToSignIn) {
      lines.push(`       ${dim("or sign in from here:")} claude mcp login ${serverName}`);
    }
    lines.push(...askLines(3, process.stdout.columns ?? DEFAULT_COLUMNS, cmd));
  }
  lines.push(
    ``,
    `  ${dim("No key was written anywhere. Keys are for CI:")} glassray login ${dim("then")} glassray token`,
  );
  card(lines);
};
