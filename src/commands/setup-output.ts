/**
 * What `setup` prints when a coding agent runs it (no terminal). The reader is
 * the agent: each block says what happened, what the agent does next, and what
 * it tells the person, so the next step never has to be worked out. The same
 * blocks, without the part for the agent, tell a person at a terminal why setup
 * stopped.
 *
 * No block ever carries a key, a token, a sign-in link or a code.
 */
import type { GlassrayServer } from "../lib/agent-mcp.js";
import type { TooOld } from "../lib/requirements.js";

/** The line that starts every instruction to the agent. */
const FOR_AGENT = "For the agent running this:";

/** Setup refused to run in a Claude Code cloud session. */
export const cloudSessionLines = (forAgent: boolean): string[] => [
  "Glassray setup cannot run here. Nothing was changed.",
  "",
  "  This is a Claude Code cloud session (Claude Code on the web). It runs on a remote machine,",
  "  not on the person's computer. Setup connects the Claude Code installed on their own computer",
  "  and opens their browser to sign in, and neither can be reached from here.",
  "",
  ...(forAgent
    ? [
        `${FOR_AGENT} stop. Do not retry, and do not look for another way to install or connect`,
        "Glassray from this session. Tell the person, in one or two sentences:",
        '  "This session runs in the cloud, so it can\'t set up Glassray on your computer. Open Claude Code',
        "  on your computer (the Claude desktop app's Code tab with a local session, or `claude` in a",
        '  terminal) and paste the same thing there."',
      ]
    : [
        "Open Claude Code on your own computer (the Claude desktop app's Code tab with a local session,",
        "or `claude` in a terminal) and run setup there.",
      ]),
];

/** Setup refused to run with a Claude Code older than it needs. */
export const tooOldLines = (old: TooOld, rerun: string, forAgent: boolean): string[] => [
  "Glassray setup stopped before changing anything: Claude Code is too old.",
  "",
  `  Claude Code here is ${old.found} (the command \`claude\`), and Glassray needs ${old.minimum} or newer.`,
  "  An older Claude Code cannot sign in to Glassray from setup (`claude mcp login`) or run",
  "  Glassray's evaluators (`--safe-mode`).",
  "",
  ...(forAgent
    ? [
        `${FOR_AGENT} Claude Code has to be updated before setup can go on. Run \`claude update\`,`,
        "then run this same command again:",
        `  ${rerun}`,
        "(`claude update` is Claude Code's own updater. It updates Claude Code and nothing else.)",
        "If you want the person's go-ahead before updating, ask only this, then do both steps on a yes:",
        `  "Glassray needs Claude Code ${old.minimum} or newer and this computer has ${old.found}. OK if I update it?"`,
        "If the update does not work, stop and tell the person:",
        `  "Claude Code on this computer is ${old.found} and Glassray needs ${old.minimum} or newer. Update Claude Code,`,
        '  then paste the setup command again."',
      ]
    : ["Update Claude Code (`claude update`), then run setup again."]),
];

/** One connection that setup is signing in to, as the blocks name it. */
export interface PendingSignIn {
  /** The agent, with its configuration directory when it has several. */
  label: string;
  /** The server's name in that agent. */
  name: string;
  /** What a person types in a terminal to sign in to it. */
  command: string;
}

/** The browser is open on the sign-in page and the person has not finished yet. */
export const waitingLines = (pending: PendingSignIn, rerun: string): string[] => [
  "Glassray setup: waiting for sign-in.",
  "",
  `  ${pending.label} · ${pending.name} is in place and needs a sign-in.`,
  "  The Glassray sign-in page is open in the person's browser. Signing in there is the only thing",
  "  they need to do.",
  "",
  `${FOR_AGENT} tell the person "Sign in on the Glassray page that opened in your browser. I'll`,
  'carry on as soon as you have." Then run this same command again right away. It waits for the',
  "sign-in and then confirms the connection:",
  `  ${rerun}`,
  "Do not ask the person a question, and do not give them a command to run.",
];

/** The sign-in closed or timed out before the person signed in; the next run opens it again. */
export const endedLines = (pending: PendingSignIn, rerun: string): string[] => [
  "Glassray setup: the sign-in ended before it was finished.",
  "",
  `  ${pending.label} · ${pending.name} is in place and still needs a sign-in.`,
  "  The sign-in page was closed, or it timed out, before the person signed in.",
  "",
  `${FOR_AGENT} tell the person "The Glassray sign-in didn't finish, so I'm opening the page`,
  'again. Please sign in there." Then run this same command again. It opens the page and waits:',
  `  ${rerun}`,
  "Do not give them a command to run.",
];

/** Setup cannot open the sign-in from here, so the person has one thing to do. */
export const needsPersonLines = (pending: PendingSignIn, rerun: string): string[] => [
  "Glassray setup: one step needs the person.",
  "",
  `  ${pending.label} · ${pending.name} is in place, but the sign-in could not be opened from here.`,
  "",
  `${FOR_AGENT} tell the person exactly this, and nothing else:`,
  `  "Open a terminal, run \`${pending.command}\`, and sign in on the page that opens. Tell me when`,
  '  you have."',
  "When they say they have, run this same command again to confirm the connection:",
  `  ${rerun}`,
];

/** Setup has waited for the sign-in over several runs and it never finished. */
export const gaveUpLines = (pending: PendingSignIn, rerun: string): string[] => [
  "Glassray setup: the sign-in has not finished.",
  "",
  `  ${pending.label} · ${pending.name} is in place. Setup has waited several minutes for the sign-in and`,
  "  nobody finished it, so it has stopped waiting.",
  "",
  `${FOR_AGENT} stop running setup. Ask the person whether a Glassray sign-in page opened in their`,
  "browser. If it did not, tell them:",
  `  "Open a terminal, run \`${pending.command}\`, and sign in on the page that opens. Tell me when`,
  '  you have."',
  "When they have signed in, run this same command once more to confirm the connection:",
  `  ${rerun}`,
];

/** One agent configuration and the Glassray connections it has. */
export interface ConnectedAgent {
  label: string;
  /** What the agent is called in a sentence: "Claude Code" or "Codex". */
  agentName: string;
  servers: GlassrayServer[];
  /** True for the configuration this run's agent uses (its CLAUDE_CONFIG_DIR / CODEX_HOME, or the default). */
  current?: boolean;
  /** What a person types to start the agent with this configuration, e.g. `CLAUDE_CONFIG_DIR=~/.claude-pool claude`. */
  start?: string;
}

/** Whether a connection is signed in and the agent reports nothing wrong with it. */
export const isWorking = (server: GlassrayServer): boolean =>
  !server.needsSignIn && !(server.attention && !server.context);

/** The organization and project a connection works in, when setup could read them. */
const whereOf = (server: GlassrayServer): { organization?: string; project?: string } => ({
  organization: server.context?.organization?.name ?? server.context?.organization?.id,
  project: server.context?.project.name ?? server.context?.project.id,
});

/** Join names as a person would: "A", "A and B", "A, B and C". */
const listed = (names: string[]): string =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** An organization a working connection reaches, by id and the name to show. */
interface ReachedOrg {
  id: string;
  name: string;
}

/**
 * The organizations an agent configuration's working connections reach: the one the connection
 * reports, else the one it is pinned to (its context lookup is optional and can come back empty).
 */
const reachedOrgs = (agent: ConnectedAgent): ReachedOrg[] =>
  agent.servers.flatMap((server) => {
    if (!isWorking(server)) return [];
    const org = server.context?.organization;
    if (org) return [{ id: org.id, name: org.name || org.id }];
    return server.organizationId ? [{ id: server.organizationId, name: server.organizationId }] : [];
  });

/** One shell word of a rerun command, as `shellWord` writes it: bare characters and quoted runs, with no space outside quotes. */
const SHELL_WORD = /(?:'[^']*'|[^\s'])+/g;

/** Flags of the rerun that belong to the connection it made, and are dropped when adding another organization. */
const OWN_FLAGS = ["--org", "--name"];

/**
 * The setup command that adds organization `orgId` to the usual settings, built from this run's
 * rerun command: without its own `--org` or `--name` (a name already taken by the connection this
 * run made), and with `--org` before any `--`, after which it would not be read as a flag. It reads
 * the command word by word, so text inside a quoted value is never taken for a flag. Null when the
 * rerun cannot be repeated as text (an endpoint with credentials in it).
 */
export const addOrgCommand = (orgId: string, rerun?: string): string | null => {
  if (!rerun) return `npx @glassray/cli@latest setup --org ${orgId}`;
  if (!rerun.startsWith("npx ")) return null;
  const words: string[] = rerun.match(SHELL_WORD) ?? [];
  const separator = words.indexOf("--");
  const flags = separator === -1 ? words : words.slice(0, separator);
  const rest = separator === -1 ? [] : words.slice(separator);
  const kept: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    const word = flags[i]!;
    if (OWN_FLAGS.includes(word)) {
      i++; // its value
      continue;
    }
    if (OWN_FLAGS.some((flag) => word.startsWith(`${flag}=`))) continue;
    kept.push(word);
  }
  return [...kept, "--org", orgId, ...rest].join(" ");
};

/** One organization the configuration this run's agent uses cannot reach, and the ones that can. */
export interface UnreachableOrg {
  agent: ConnectedAgent;
  org: ReachedOrg;
  elsewhere: ConnectedAgent[];
}

/**
 * Organizations another configuration of the same agent reaches but the one this run's agent
 * uses does not: a new session started the usual way would not see them.
 */
export const unreachableHere = (agents: ConnectedAgent[]): UnreachableOrg[] => {
  const found: UnreachableOrg[] = [];
  for (const here of agents.filter((agent) => agent.current)) {
    const reached = new Set(reachedOrgs(here).map((org) => org.id));
    const others = agents.filter((a) => a !== here && a.agentName === here.agentName);
    const orgs = new Map<string, ReachedOrg>();
    for (const other of others) for (const org of reachedOrgs(other)) orgs.set(org.id, org);
    for (const org of orgs.values()) {
      if (reached.has(org.id)) continue;
      const elsewhere = others.filter((o) => reachedOrgs(o).some((r) => r.id === org.id));
      found.push({ agent: here, org, elsewhere });
    }
  }
  return found;
};

/** What the agent tells the person when an organization is connected only in another configuration. */
const unreachableLines = (missing: UnreachableOrg[], firstAsk: string, rerun?: string): string[] => {
  const lines = [
    `${FOR_AGENT} setup is finished, but the ${missing[0]!.agent.agentName} settings this session uses`,
    "cannot reach every organization above, so a new session started the usual way would not either:",
  ];
  for (const { agent, org, elsewhere } of missing) {
    const where = listed(elsewhere.map((e) => e.label));
    lines.push(`  ${org.name} (${org.id}) is connected only in ${where}, not in ${agent.label}.`);
  }
  lines.push("Run nothing else. Tell the person, for each organization above, the two ways to use it:");
  for (const { agent, org, elsewhere } of missing) {
    const start = elsewhere.find((e) => e.start)?.start;
    if (start) {
      lines.push(`  - Start ${agent.agentName} with \`${start}\`, which uses the settings that reach ${org.name}.`);
    }
    const add = addOrgCommand(org.id, rerun);
    lines.push(
      add
        ? `  - Or add ${org.name} to the usual settings too: run \`${add}\`,`
        : `  - Or add ${org.name} to the usual settings too: run the same setup command as before with \`--org ${org.id}\` added,`,
      `    sign in, then open a new ${agent.agentName} session.`,
    );
  }
  lines.push(`Then a good first thing to ask there: "${firstAsk}"`);
  return lines;
};

/**
 * Everything is connected: say to which organization and project, and what to try first.
 * When an organization is connected only in another configuration of the agent, say so
 * instead of sending the agent to a new session that still could not reach it.
 */
export const connectedLines = (
  agents: ConnectedAgent[],
  firstAsk: string,
  rerun?: string,
): string[] => {
  const lines = ["Glassray setup: connected.", ""];
  const connected: { agentName: string; organization?: string; project?: string }[] = [];
  for (const agent of agents) {
    for (const server of agent.servers) {
      lines.push(`  ${agent.label} · ${server.name}`);
      if (server.needsSignIn) {
        lines.push("    Not signed in. This run did not sign in to it.");
      } else if (server.attention && !server.context) {
        lines.push(`    Not working: ${server.problem ?? "not confirmed"}. ${server.attention}`);
      } else {
        const where = whereOf(server);
        lines.push(`    Organization: ${where.organization ?? "(name not available)"}`);
        lines.push(`    Project: ${where.project ?? "(name not available)"}`);
        connected.push({ agentName: agent.agentName, ...where });
      }
      lines.push("");
    }
  }
  const agentNames = [...new Set(connected.map((c) => c.agentName))];
  const places = [
    ...new Set(
      connected
        .filter((c) => c.organization && c.project)
        .map((c) => `the organization ${c.organization} and the project ${c.project}`),
    ),
  ];
  const where =
    places.length === 1 && connected.every((c) => c.organization && c.project)
      ? `, in ${places[0]}`
      : ": the connections are listed above";
  const missing = unreachableHere(agents);
  if (missing.length) return [...lines, ...unreachableLines(missing, firstAsk, rerun)];
  lines.push(
    `${FOR_AGENT} setup is finished. Run nothing else. Tell the person:`,
    `  1. Glassray is connected to ${listed(agentNames)}${where}.`,
    `  2. To use it, open a new ${listed(agentNames)} session. This one started before the connection`,
    "     existed, so it cannot see Glassray.",
    `  3. A good first thing to ask there: "${firstAsk}"`,
  );
  return lines;
};

/** Setup ran but something failed, or nothing it found works: say what, and do not call it connected. */
export const problemLines = (agents: ConnectedAgent[], errors: string[]): string[] => {
  const lines = ["Glassray setup: not finished. Something went wrong.", ""];
  for (const agent of agents) {
    for (const server of agent.servers) {
      const state = server.needsSignIn
        ? "not signed in"
        : isWorking(server)
          ? "connected"
          : `not working: ${server.problem ?? "not confirmed"}`;
      lines.push(`  ${agent.label} · ${server.name}: ${state}`);
    }
  }
  if (errors.length) lines.push("", "  What failed:", ...errors.map((error) => `    ${error}`));
  lines.push(
    "",
    `${FOR_AGENT} setup did not finish. Tell the person what failed, in their words, using the lines`,
    "above. Run the same command again at most once; if it fails the same way, stop and say so.",
  );
  return lines;
};
