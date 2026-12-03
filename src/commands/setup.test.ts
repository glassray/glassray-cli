import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import { isValidServerName } from "../lib/agent-mcp.js";
import {
  askLines,
  defaultPinnedName,
  endpointServerName,
  FIRST_ASKS,
  orgPickerLabels,
  parseOrgChoices,
  pinnedNameWithId,
  TRACING_PROMPT,
} from "./setup.js";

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

  it("names it after the organization when the name is known, as a name Claude Code accepts", () => {
    expect(defaultPinnedName("org_01HV8KABCDEF", "Acme Inc.")).toBe("glassray-acme-inc");
    expect(defaultPinnedName("org_01HV8KABCDEF", "Müller GmbH")).toBe("glassray-muller-gmbh");
    // One letter says nothing: the id.
    expect(defaultPinnedName("org_01HV8KABCDEF", "É")).toBe("glassray-abcdef");
    // Nothing usable in the name: the id again.
    expect(defaultPinnedName("org_01HV8KABCDEF", "日本")).toBe("glassray-abcdef");
    const long = defaultPinnedName("org_01HV8KABCDEF", "a".repeat(200));
    expect(long.length).toBeLessThanOrEqual(64);
    expect(isValidServerName(long)).toBe(true);
  });
});

describe("pinnedNameWithId", () => {
  it("adds the end of the id to a taken name and stays a valid server name", () => {
    expect(pinnedNameWithId("glassray-acme", "org_01HV8KABCDEF")).toBe("glassray-acme-abcdef");
    const long = pinnedNameWithId(`glassray-${"a".repeat(40)}`, "org_01HV8KABCDEF");
    expect(isValidServerName(long)).toBe(true);
  });
});

describe("parseOrgChoices", () => {
  it("reads the organizations, with an empty name where one is missing", () => {
    expect(
      parseOrgChoices({
        orgs: [{ id: "org_a1", name: "Acme", roleSlug: "admin" }, { id: "org_b2" }],
      }),
    ).toEqual([
      { id: "org_a1", name: "Acme" },
      { id: "org_b2", name: "" },
    ]);
    expect(parseOrgChoices({ orgs: [] })).toEqual([]);
    // The id standing in for a name is no name; control characters never reach the terminal.
    expect(
      parseOrgChoices({
        orgs: [
          { id: "org_c3", name: "org_c3" },
          { id: "org_d4", name: "Acme\n  2. Other\u001b[2K" },
        ],
      }),
    ).toEqual([
      { id: "org_c3", name: "" },
      { id: "org_d4", name: "Acme   2. Other [2K" },
    ]);
  });

  it("refuses a body that is not a list of organizations", () => {
    expect(parseOrgChoices({})).toBeNull();
    expect(parseOrgChoices(null)).toBeNull();
    expect(parseOrgChoices("<html>")).toBeNull();
    expect(parseOrgChoices({ orgs: [{ id: "acme", name: "Acme" }] })).toBeNull();
  });
});

describe("orgPickerLabels", () => {
  it("shows each organization by name with its id, and marks the ones that already have a server", () => {
    expect(
      orgPickerLabels(
        [
          { id: "org_a", name: "Acme" },
          { id: "org_b", name: "Beta" },
        ],
        ["org_b"],
      ),
    ).toEqual(["Acme  (org_a)", "Beta  (org_b)  already has a server"]);
  });
});

describe("FIRST_ASKS", () => {
  it("offers more than tracing: one example per thing the plugin does, tracing first", () => {
    expect(FIRST_ASKS.length).toBeGreaterThan(1);
    expect(FIRST_ASKS[0]?.prompt).toBe(TRACING_PROMPT);
    expect(new Set(FIRST_ASKS.map((ask) => ask.prompt)).size).toBe(FIRST_ASKS.length);
  });
});

describe("askLines", () => {
  /** Strip colour codes, so widths are what the terminal shows. */
  const plain = (lines: string[]): string[] => lines.map((l) => stripVTControlCharacters(l));

  it("puts label and sentence on one row when the terminal is wide enough", () => {
    const lines = plain(askLines(2, 120));
    expect(lines).toHaveLength(1 + FIRST_ASKS.length);
    expect(lines[1]).toContain("Set up tracing");
    expect(lines[1]).toContain(TRACING_PROMPT);
  });

  it("puts each sentence under its label on a narrow terminal, so no line is wider than it", () => {
    const lines = plain(askLines(2, 80));
    expect(lines).toHaveLength(1 + 2 * FIRST_ASKS.length);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(80);
  });
});
