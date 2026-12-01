/**
 * `glassray setup` — the installer. It puts Glassray into your coding agent and
 * stops: it installs (or updates) the Glassray plugin in Claude Code, which
 * brings the MCP server and the skills, tells you which server to sign in to,
 * and prints the sentence that starts tracing setup. Everything after that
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
  type GlassrayServer,
  type PluginState,
} from "../lib/claude-code.js";
import { DEFAULT_ENDPOINT } from "../lib/config.js";
import { boolFlag, parseCommand, strFlag, type Context } from "../lib/context.js";
import { CliError } from "../lib/errors.js";
import { confirm, prompt } from "../lib/prompt.js";
import {
  banner,
  bold,
  bullet,
  card,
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

/** What to say to the coding agent once Glassray is connected: it starts the plugin's tracing skill. */
export const TRACING_PROMPT = "Set up Glassray tracing for this repo.";

/** The path of the MCP endpoint on a Glassray deployment. */
const MCP_PATH = "/api/public/mcp";

/** What Claude Code has before or after setup ran. */
export interface AgentState {
  plugin: PluginState;
  servers: GlassrayServer[];
}

/** What setup does about the plugin. */
export type PluginAction = "install" | "update";

/** Which server the person signs in to, and why that one. */
export interface SignInTarget {
  name: string;
  /** True when a hand-added server with the plugin's URL is shown instead of the plugin's own. */
  hidesPluginServer: boolean;
}

/** Install the plugin when it is missing, update it when it is there. */
export const pluginActionFor = (state: AgentState): PluginAction =>
  state.plugin.installed ? "update" : "install";

/**
 * The server to sign in to in `/mcp`. A hand-added server with the bare URL
 * wins, because Claude Code shows it and hides the plugin's; otherwise it is
 * the plugin's own server.
 */
export const signInTargetFor = (servers: GlassrayServer[]): SignInTarget => {
  const manual = servers.find((server) => server.kind === "manual");
  return manual
    ? { name: manual.name, hidesPluginServer: true }
    : { name: PLUGIN_SERVER_NAME, hidesPluginServer: false };
};

/** A default name for a server pinned to an organization: `glassray-` plus the end of its id. */
export const defaultPinnedName = (organizationId: string): string =>
  `glassray-${organizationId.slice(-6).toLowerCase()}`;

/** Read what Claude Code has now: the plugin's state and its Glassray servers. */
const readAgentState = (mcpUrl: string): AgentState => {
  const plugins = runClaude(["plugin", "list", "--json"]);
  const servers = runClaude(["mcp", "list"]);
  if (!servers.ok) {
    throw new CliError(
      `\`claude mcp list\` failed: ${servers.stderr.trim() || "no output"}`,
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
const installPlugin = (): void => {
  // Adding a marketplace that is already there can fail; the install below is the real test.
  runClaude(["plugin", "marketplace", "add", PLUGIN_MARKETPLACE_SOURCE]);
  const installed = runClaude(["plugin", "install", PLUGIN_ID]);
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
const updatePlugin = (): boolean => {
  const refreshed = runClaude(["plugin", "marketplace", "update", PLUGIN_MARKETPLACE_NAME]);
  const updated = runClaude(["plugin", "update", PLUGIN_ID]);
  return refreshed.ok && updated.ok;
};

/** Ask for an organization id until the answer looks like one. TTY-only (the caller gates). */
const promptOrgId = async (): Promise<string> => {
  for (;;) {
    const answer = await prompt("Organization id (org_…):");
    if (isOrgId(answer)) return answer;
    warn("that is not an organization id; it starts with org_");
  }
};

/** Add a server pinned to one organization. Throws when Claude Code refuses. */
const addPinnedServer = (name: string, url: string): void => {
  const added = runClaude(["mcp", "add", "--transport", "http", "--scope", "user", name, url]);
  if (!added.ok) {
    throw new CliError(
      `could not add the server "${name}": ${lastLine(added.stderr || added.stdout)}`,
    );
  }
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
const maybeAddPinnedServer = async (
  ctx: Context,
  mcpUrl: string,
  servers: GlassrayServer[],
  opts: { org: string | undefined; name: string | undefined; yes: boolean },
): Promise<AddedServer | null> => {
  let organizationId = opts.org;
  if (organizationId === undefined) {
    if (opts.yes || ctx.json || !process.stdin.isTTY) return null;
    const wanted = await confirm(
      "Do you also work in another Glassray organization and want a second server for it?",
    );
    if (!wanted) return null;
    organizationId = await promptOrgId();
  }
  const existing = servers.find(
    (server) => server.kind === "pinned" && server.organizationId === organizationId,
  );
  if (existing) {
    info(`${existing.name} is already pinned to ${organizationId}; nothing to add`);
    return null;
  }
  const name = opts.name ?? defaultPinnedName(organizationId);
  if (!isValidServerName(name)) {
    throw new CliError(`"${name}" is not a usable server name (letters, digits, - and _ only)`);
  }
  const url = pinnedServerUrl(mcpUrl, organizationId);
  addPinnedServer(name, url);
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
    `  Then ask your agent: ${cmd(TRACING_PROMPT)}`,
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
      return `${server.name}  ${dim("added by hand; its organization is the one you signed in to")}`;
  }
};

/** The `setup` command. */
export const cmdSetup = async (ctx: Context, args: string[]): Promise<void> => {
  const { values } = parseCommand(args, {
    org: { type: "string" },
    name: { type: "string" },
    yes: { type: "boolean", short: "y" },
  });
  const org = strFlag(values, "org");
  const name = strFlag(values, "name");
  const yes = boolFlag(values, "yes");
  if (org !== undefined && !isOrgId(org)) {
    throw new CliError(`--org takes an organization id (org_…), got "${org}"`);
  }
  if (name !== undefined && org === undefined) {
    throw new CliError("--name names the server that --org adds; pass --org too");
  }
  const mcpUrl = `${ctx.endpoint}${MCP_PATH}`;

  const version = claudeCodeVersion();
  if (version === null) {
    if (ctx.json) printData({ agent: null, mcpUrl, prompt: TRACING_PROMPT });
    else printManualSteps(mcpUrl);
    throw new CliError("nothing was installed: Claude Code is the agent this command sets up");
  }

  if (!ctx.json) banner("glassray setup", "Put Glassray into your coding agent.");
  const look = spinner("Looking at Claude Code (this checks every MCP server, so it can take a moment)");
  let before: AgentState;
  try {
    before = readAgentState(mcpUrl);
  } catch (err) {
    look.fail("could not read Claude Code's servers");
    throw err;
  }
  look.succeed(`Claude Code ${version}`);

  // A hand-added server on the plugin's URL: say so before touching anything.
  const manual = before.servers.filter((server) => server.kind === "manual");
  for (const server of manual) {
    info(
      `${bold(server.name)} is already a Glassray server here, added by hand. Claude Code shows it in place of the plugin's server.`,
    );
  }

  // The plugin: the MCP server and the skills.
  const action = pluginActionFor(before);
  const work = spinner(
    action === "install" ? "Installing the Glassray plugin" : "Updating the Glassray plugin",
  );
  let updateRan = true;
  try {
    if (action === "install") installPlugin();
    else updateRan = updatePlugin();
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

  const added = await maybeAddPinnedServer(ctx, mcpUrl, before.servers, { org, name, yes });
  if (added) success(`added ${added.name}, pinned to ${added.organizationId}`);

  const after = readAgentState(mcpUrl);
  const target = signInTargetFor(after.servers);
  // The plugin's own server always points at production, whatever --endpoint says.
  const customEndpoint = ctx.endpoint !== DEFAULT_ENDPOINT;
  const noServerForEndpoint = customEndpoint && after.servers.length === 0;

  if (ctx.json) {
    printData({
      agent: "claude-code",
      agentVersion: version,
      mcpUrl,
      plugin: { action, version: after.plugin.version, enabled: after.plugin.enabled },
      servers: after.servers,
      added,
      signIn: noServerForEndpoint ? null : target.name,
      prompt: TRACING_PROMPT,
    });
    return;
  }

  const lines: string[] = [
    `  ${bullet("ok")} Glassray plugin ${after.plugin.version ? dim(`v${after.plugin.version}`) : ""}`.trimEnd(),
  ];
  if (!after.plugin.enabled) {
    lines.push(`    ${dim("It is disabled. Turn it on with")} claude plugin enable ${PLUGIN_ID}`);
  }
  if (after.servers.length > 0) {
    lines.push(``, `  ${bold("Glassray servers in Claude Code")}`);
    for (const server of after.servers) lines.push(`    ${describeServer(server)}`);
  }
  if (target.hidesPluginServer) {
    lines.push(
      ``,
      `  ${dim(`${target.name} uses the same URL as the plugin's server, so Claude Code lists it`)}`,
      `  ${dim(`and hides ${PLUGIN_SERVER_NAME}. To use the plugin's instead:`)} claude mcp remove ${target.name}`,
    );
  }
  if (noServerForEndpoint) {
    lines.push(
      ``,
      `  ${bullet("warn")} The plugin's server points at ${DEFAULT_ENDPOINT}. For ${ctx.endpoint}, add one:`,
      `    claude mcp add --transport http glassray-dev ${mcpUrl}`,
    );
  }
  lines.push(
    ``,
    `  ${bold("Next")}`,
    `    1. Open Claude Code ${dim("(restart it if it is running)")} and run ${cmd("/mcp")}`,
    `    2. Select ${cmd(noServerForEndpoint ? "the server you added" : target.name)} and sign in ${dim("(once per server, in your browser)")}`,
    `    3. Ask it: ${cmd(TRACING_PROMPT)}`,
    ``,
    `  ${dim("No key was written anywhere. Keys are for CI:")} glassray login ${dim("then")} glassray token`,
  );
  card(lines);
};
