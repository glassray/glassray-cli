/**
 * Commands this CLI used to have. Each still answers, with one line saying it is
 * retired and what to use now, and a failing exit code, so a script or CI job
 * that still calls one (`glassray check` was a CI gate) fails loudly and
 * explains itself instead of printing "unknown command".
 */

/** What to do now that tracing setup lives in the agent plugin. */
const USE_SETUP =
  "run `glassray setup`, then ask your coding agent: Set up Glassray tracing for this repo.";
/** What to say about a Glassray Coach command. */
const COACH_GONE = "Glassray Coach, the local edition, was retired, and its commands went with it.";

/** Retired command → what to use now. */
export const RETIRED_COMMANDS: Record<string, string> = {
  // Setup steps the agent plugin's tracing skill does now.
  init: `the bundled skill was replaced by the Glassray agent plugin: ${USE_SETUP}`,
  instrument: `the agent plugin's tracing skill wires the SDK now: ${USE_SETUP}`,
  verify: `the agent plugin's tracing skill checks that a trace lands: ${USE_SETUP}`,
  detect: `the agent plugin's tracing skill inspects the repo: ${USE_SETUP}`,
  // Thin wrappers around the dashboard.
  connect: "connect trace sources, Slack and GitHub in the dashboard at https://app.glassray.ai.",
  status: "see sources and trace counts in the dashboard at https://app.glassray.ai.",
  doctor: "there is no local server to check any more; `glassray whoami` confirms a key works.",
  upgrade: "update with `npm i -g @glassray/cli@latest`, or run it with `npx @glassray/cli@latest`.",
  // Glassray Coach.
  start: COACH_GONE,
  traces: COACH_GONE,
  flows: COACH_GONE,
  evals: COACH_GONE,
  deviations: COACH_GONE,
  discovery: COACH_GONE,
  experiments: COACH_GONE,
  fix: COACH_GONE,
  runs: COACH_GONE,
  stats: COACH_GONE,
  usage: COACH_GONE,
  pull: COACH_GONE,
  push: COACH_GONE,
  run: COACH_GONE,
  compare: COACH_GONE,
  check: COACH_GONE,
  link: COACH_GONE,
};

/** The message for a retired command, or null when the command was never retired. */
export const retiredMessage = (command: string): string | null => {
  // Own keys only: `toString` and friends are on every object.
  const what = Object.hasOwn(RETIRED_COMMANDS, command) ? RETIRED_COMMANDS[command] : undefined;
  return what ? `\`glassray ${command}\` was retired: ${what}` : null;
};
