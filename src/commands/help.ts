/**
 * The branded landing screen — what bare `glassray` and `glassray --help` print:
 * the mark, the command reference, and the guide links.
 */
import {
  bold,
  compactBrand,
  dim,
  GUIDES,
  heading,
  link,
  maybeScheduleUpdateRefresh,
  MODE_OUT,
  PALETTE,
  paint,
  readUpdateNotice,
  renderMark,
  VERSION,
} from "../lib/ui.js";

/** The command reference, grouped the way people use it. */
const COMMAND_SECTIONS: { title: string; note?: string; rows: [string, string][] }[] = [
  {
    title: "SET UP",
    rows: [
      ["setup", "Connect Claude Code and Codex to Glassray over MCP"],
      ["setup --org <id>", "Add a server pinned to an organization (beside any plain one already there)"],
      ["setup --claude-home <dir>", "Also set up another Claude Code configuration directory"],
      ["setup --codex-home <dir>", "Also set up another Codex configuration directory"],
    ],
  },
  {
    title: "KEYS",
    note: "for CI and headless agents; an interactive agent signs in with OAuth instead",
    rows: [
      ["login / logout", "Pair this machine with your Glassray org and store an org key"],
      ["whoami", "Who and which org the stored key resolves to"],
      ["token", "Print the stored org key — export GLASSRAY_TOKEN=\"$(glassray token)\""],
      ["mcp add|remove", "A key-authenticated server in .mcp.json (Bearer ${GLASSRAY_TOKEN})"],
    ],
  },
];

/** Two-column row: fixed-width bright-bold command cell + its description. */
const row = (cell: string, description: string, cellWidth: number): string =>
  `    ${bold(paint(cell.padEnd(cellWidth), PALETTE.brandBright))}  ${description}`;

/** Render the landing screen as one string. */
export const renderLanding = (width: number = process.stdout.columns ?? 80): string => {
  const out: string[] = [];
  const wide = width >= 50 && MODE_OUT !== "plain";

  if (wide) {
    const mark = renderMark(MODE_OUT);
    const right = ["", `${bold("g l a s s r a y")}   ${dim(`v${VERSION}`)}`, "", "Put Glassray into your coding agent.", "", ""];
    for (let i = 0; i < mark.length; i += 1) out.push(`  ${mark[i]}      ${right[i] ?? ""}`.trimEnd());
  } else {
    out.push(`  ${compactBrand()}`);
    out.push("  Put Glassray into your coding agent.");
  }
  out.push("");

  const cellWidth = Math.max(...COMMAND_SECTIONS.flatMap((s) => s.rows.map(([cell]) => cell.length)));
  for (const section of COMMAND_SECTIONS) {
    out.push(`  ${heading(section.title)}${section.note ? `   ${dim(section.note)}` : ""}`);
    for (const [cell, description] of section.rows) out.push(row(cell, description, cellWidth));
    out.push("");
  }

  out.push(`  ${heading("LEARN")}`);
  out.push(`    ${"Setup guide".padEnd(cellWidth)}  ${link(GUIDES.setup)}`);
  out.push(`    ${"CLI reference".padEnd(cellWidth)}  ${link(GUIDES.cli)}`);
  out.push(`    ${"MCP guide".padEnd(cellWidth)}  ${link(GUIDES.mcp)}`);
  out.push(`    ${"Source".padEnd(cellWidth)}  ${link(GUIDES.github)}`);
  out.push("");
  out.push(`  Run ${bold(paint("glassray setup", PALETTE.brandBright))} to begin.`);

  const notice = readUpdateNotice();
  if (notice) {
    out.push("");
    out.push(`  ${notice}`);
  }
  out.push("");
  return out.join("\n");
};

/** Print the landing screen (bare command / `--help`). */
export const showLanding = (): void => {
  maybeScheduleUpdateRefresh();
  process.stdout.write(`${renderLanding()}\n`);
};
