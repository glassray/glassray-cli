import { describe, expect, it } from "vitest";
import {
  addOrgCommand,
  cloudSessionLines,
  connectedLines,
  endedLines,
  unreachableHere,
  gaveUpLines,
  needsPersonLines,
  tooOldLines,
  waitingLines,
} from "./setup-output.js";

const RERUN = "npx @glassray/cli@latest setup";
const pending = { label: "Claude Code", name: "glassray", command: "claude mcp login glassray" };
const old = { found: "2.1.87", minimum: "2.1.186" };

/** Every block setup can print for an agent, as text. */
const everyBlock = (): string[] =>
  [
    cloudSessionLines(true),
    cloudSessionLines(false),
    tooOldLines(old, RERUN, true),
    tooOldLines(old, RERUN, false),
    waitingLines(pending, RERUN),
    needsPersonLines(pending, RERUN),
    gaveUpLines(pending, RERUN),
    endedLines(pending, RERUN),
    connectedLines(
      [
        {
          label: "Claude Code",
          agentName: "Claude Code",
          servers: [
            {
              name: "glassray",
              url: "https://app.glassray.ai/api/public/mcp",
              kind: "manual",
              needsSignIn: false,
              context: {
                organization: { id: "org_1", name: "Acme Robotics" },
                project: { id: "proj_1", name: "Production" },
              },
            },
          ],
        },
      ],
      "Look at my recent Glassray traces and tell me what goes wrong.",
    ),
  ].map((lines) => lines.join("\n"));

describe("what setup prints for an agent", () => {
  it("never carries a link, so no sign-in address or code can be echoed", () => {
    for (const block of everyBlock()) expect(block).not.toMatch(/https?:\/\//);
  });

  it("tells the agent in a cloud session to stop and where the person should go", () => {
    const block = cloudSessionLines(true).join("\n");
    expect(block).toContain("Nothing was changed");
    expect(block).toContain("stop. Do not retry");
    expect(block).toContain("Open Claude Code");
  });

  it("names the version found, the version needed and how to update", () => {
    const block = tooOldLines(old, RERUN, true).join("\n");
    expect(block).toContain("Claude Code here is 2.1.87");
    expect(block).toContain("needs 2.1.186 or newer");
    expect(block).toContain("`claude update`");
    expect(block).toContain(RERUN);
    // The agent may want the person's yes before it updates their Claude Code: it gets the question,
    // and is never told to skip asking (agents read that as a reason to refuse).
    expect(block).toContain("OK if I update it?");
    expect(block).not.toMatch(/without asking/i);
  });

  it("tells a waiting agent to run the same command again and not to hand over a command", () => {
    const block = waitingLines(pending, RERUN).join("\n");
    expect(block).toContain(RERUN);
    expect(block).toContain("do not give them a command to run");
    expect(block).not.toContain("claude mcp login");
  });

  it("says the page will be opened again, not that it is open, when a sign-in ended", () => {
    const block = endedLines(pending, RERUN).join("\n");
    expect(block).toContain(RERUN);
    expect(block).not.toContain("is open in the person's browser");
    expect(block).not.toContain("claude mcp login");
  });

  it("gives the person exactly one thing to do when the sign-in cannot be opened", () => {
    const block = needsPersonLines(pending, RERUN).join("\n");
    expect(block).toContain("`claude mcp login glassray`");
    expect(block).toContain("exactly this, and nothing else");
  });

  it("says which organization and project, the new session, and what to try", () => {
    const block = everyBlock().at(-1)!;
    expect(block).toContain("Glassray setup: connected.");
    expect(block).toContain(
      "Glassray is connected to Claude Code, in the organization Acme Robotics and the project Production.",
    );
    expect(block).toContain("open a new Claude Code session");
    expect(block).toContain("Look at my recent Glassray traces");
  });

  it("points at the list when there is more than one place, and shows a connection left alone", () => {
    const server = (name: string, organization: string, needsSignIn = false) => ({
      name,
      url: "https://app.glassray.ai/api/public/mcp",
      kind: "manual" as const,
      needsSignIn,
      ...(needsSignIn
        ? {}
        : {
            context: {
              organization: { id: "org_1", name: organization },
              project: { id: "proj_1", name: "Production" },
            },
          }),
    });
    const block = connectedLines(
      [
        { label: "Claude Code", agentName: "Claude Code", servers: [server("glassray", "Acme")] },
        {
          label: "Codex",
          agentName: "Codex",
          servers: [server("glassray", "Beta"), server("old-pin", "", true)],
        },
      ],
      "Ask.",
    ).join("\n");
    expect(block).toContain("Glassray is connected to Claude Code and Codex: the connections are listed above.");
    expect(block).toContain("Not signed in. This run did not sign in to it.");
  });
});

/** A working connection signed into one organization's default project. */
const signedInto = (name: string, org: { id: string; name: string }) => ({
  name,
  url: "https://app.glassray.ai/api/public/mcp",
  kind: "manual" as const,
  needsSignIn: false,
  context: { organization: org, project: { id: "proj_1", name: "Default" } },
});

/** The case setup met on a machine with two Claude Code configurations: the new organization landed only in the one this session does not use. */
const splitAcrossConfigs = [
  {
    label: "Claude Code (default)",
    agentName: "Claude Code",
    current: true,
    start: "claude",
    servers: [signedInto("glassray", { id: "org_aai", name: "AdvisoryAI" })],
  },
  {
    label: "Claude Code (~/.claude-pool)",
    agentName: "Claude Code",
    start: "CLAUDE_CONFIG_DIR=~/.claude-pool claude",
    servers: [
      signedInto("glassray-advisoryai", { id: "org_aai", name: "AdvisoryAI" }),
      signedInto("glassray", { id: "org_test", name: "Test" }),
    ],
  },
];

describe("an organization connected only in another configuration", () => {
  it("is found for the configuration this session uses", () => {
    expect(unreachableHere(splitAcrossConfigs)).toEqual([
      expect.objectContaining({ org: { id: "org_test", name: "Test" } }),
    ]);
  });

  it("is said plainly, with the two ways to reach it, instead of sending the agent to a new session", () => {
    const text = connectedLines(
      splitAcrossConfigs,
      "Look at my recent Glassray traces",
      "npx @glassray/cli@latest setup",
    ).join("\n");
    expect(text).toContain(
      "Test (org_test) is connected only in Claude Code (~/.claude-pool), not in Claude Code (default).",
    );
    expect(text).toContain("`CLAUDE_CONFIG_DIR=~/.claude-pool claude`");
    expect(text).toContain("`npx @glassray/cli@latest setup --org org_test`");
    expect(text).not.toContain("This one started before the connection");
  });

  it("replaces an organization the rerun already named", () => {
    const text = connectedLines(
      splitAcrossConfigs,
      "Ask",
      "npx @glassray/cli@latest setup --org org_other",
    ).join("\n");
    expect(text).toContain("`npx @glassray/cli@latest setup --org org_test`");
    expect(text).not.toContain("org_other");
  });

  it("changes nothing when the configuration this session uses reaches every organization", () => {
    const together = [
      {
        ...splitAcrossConfigs[0]!,
        servers: [
          signedInto("glassray-test", { id: "org_test", name: "Test" }),
        ],
      },
      splitAcrossConfigs[1]!,
    ];
    // AdvisoryAI is reached only in the pool here, so it is the one reported.
    expect(unreachableHere(together).map((m) => m.org.id)).toEqual(["org_aai"]);
    const one = [{ ...splitAcrossConfigs[0]! }];
    expect(unreachableHere(one)).toEqual([]);
    expect(connectedLines(one, "Ask").join("\n")).toContain(
      "open a new Claude Code session",
    );
  });

  it("counts a working connection pinned to an organization even when its context came back empty", () => {
    const pinned = [
      {
        ...splitAcrossConfigs[0]!,
        servers: [
          signedInto("glassray", { id: "org_aai", name: "AdvisoryAI" }),
          { ...signedInto("glassray-test", { id: "x", name: "x" }), context: undefined, organizationId: "org_test" },
        ],
      },
      splitAcrossConfigs[1]!,
    ];
    expect(unreachableHere(pinned)).toEqual([]);
  });

  it("says to repeat the earlier command when it cannot be written out", () => {
    const text = connectedLines(splitAcrossConfigs, "Ask", "the same command as before").join("\n");
    expect(text).toContain("run the same setup command as before with `--org org_test` added");
    expect(text).not.toContain("npx @glassray/cli@latest setup --org");
  });
});

describe("the command that adds an organization", () => {
  it("drops the rerun's own organization and connection name, which the first connection holds", () => {
    expect(
      addOrgCommand("org_b", "npx @glassray/cli@latest setup --org org_a --name team --project p1"),
    ).toBe("npx @glassray/cli@latest setup --project p1 --org org_b");
    expect(addOrgCommand("org_b", "npx @glassray/cli@latest setup --name 'my team' --org=org_a")).toBe(
      "npx @glassray/cli@latest setup --org org_b",
    );
  });

  it("never takes text inside a quoted value for a flag", () => {
    expect(
      addOrgCommand("org_b", "npx @glassray/cli@latest setup --claude-home '/home/me/Claude --name work' --name team"),
    ).toBe("npx @glassray/cli@latest setup --claude-home '/home/me/Claude --name work' --org org_b");
  });

  it("puts --org before a --, where it is still read as a flag", () => {
    expect(addOrgCommand("org_b", "npx @glassray/cli@latest setup -- extra")).toBe(
      "npx @glassray/cli@latest setup --org org_b -- extra",
    );
    expect(addOrgCommand("org_b", "npx @glassray/cli@latest setup --")).toBe(
      "npx @glassray/cli@latest setup --org org_b --",
    );
  });

  it("keeps a custom endpoint and gives up on one it cannot repeat", () => {
    expect(addOrgCommand("org_b", "npx @glassray/cli@latest setup --endpoint http://localhost:3000")).toBe(
      "npx @glassray/cli@latest setup --endpoint http://localhost:3000 --org org_b",
    );
    expect(addOrgCommand("org_b", "the same command as before")).toBeNull();
    expect(addOrgCommand("org_b")).toBe("npx @glassray/cli@latest setup --org org_b");
  });
});
