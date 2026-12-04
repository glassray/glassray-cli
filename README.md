![Glassray](https://glassray.ai/docs/images/glassray_cover.jpeg)

# @glassray/cli

[![npm](https://img.shields.io/npm/v/@glassray/cli.svg)](https://www.npmjs.com/package/@glassray/cli)

The installer for [Glassray](https://glassray.ai): one command puts Glassray into your coding
agent.

```sh
npx @glassray/cli@latest setup
```

Run it in a terminal, or paste it into Claude Code or Codex on your own computer and let the
agent run it. Requires Node 20.6+ and either `claude` (Claude Code 2.1.186 or newer) or `codex`
on your PATH. With both installed, setup connects both. The Glassray MCP server supplies skills for tracing, investigation,
evaluators and testing fixes through its `get_skill` tool.

## What `setup` does

0. Checks, before it changes anything and without the network, that it can work here: see
   [What setup checks first](#what-setup-checks-first).
1. Lists the Glassray connections visible to each agent.
2. Offers to add a named connection for a second organization. You pick once for both agents.
3. Registers the server URL in each agent's user configuration, reusing matching connections.
4. Opens each agent's browser sign-in when authentication is needed. Choose your organization
   and project there, then open a new agent session.

With `--json`, with `--no-login`, or when `CI` is set (to anything but `false` or `0`), setup
leaves sign-in to you. Use
`claude mcp login <name>` or `codex mcp login <name>` for that agent's connection; setup prints
the exact command, including the configuration directory when it is not the one your shell uses.

### What setup checks first

- **It is on your own computer.** In a Claude Code cloud session (Claude Code on the web, where
  `CLAUDE_CODE_REMOTE` is `true`) setup stops at once and changes nothing: the Claude Code there
  is the sandbox's, and no browser it opens reaches you. Run it in Claude Code on your computer.
- **Claude Code is 2.1.186 or newer.** That is the first version with `claude mcp login`, which
  signs in to Glassray, and it is new enough for `--safe-mode` (first in 2.1.169), which
  Glassray's evaluator runner starts Claude Code with. An older one is refused before anything
  is added, with the version found and the minimum: update Claude Code (`claude update`). A
  version setup cannot read is never refused.
- **Node is 20.6 or newer.**

### When a coding agent runs setup

An agent runs commands without a terminal, and `claude mcp login` refuses to start without one.
So when setup has no terminal it starts the sign-in itself, in the background, under a
pseudo-terminal (`script`, which macOS and Linux ship): the browser opens on the Glassray
sign-in page and nobody has to copy a command. Setup then waits until 70 seconds after the run
began. Confirming the connection afterwards can take another 20 to 30 seconds, so this keeps the
whole run inside the two minutes an agent usually allows a command.

Where no browser can be shown to the person (over SSH, or on a Linux machine with no display,
such as a container), setup does not start a sign-in it could only wait on: it gives the person
the one command to run instead.

What it prints is written for the agent to act on. Each run ends with one of these:

| First line | Exit code | What the agent is told |
| --- | --- | --- |
| `Glassray setup: connected.` | 0 | Done. Tell the person the organization and project, to open a new session, and what to ask first. |
| `Glassray setup: waiting for sign-in.` | 0 | Run the same command again now. The sign-in already open is waited on; no second page opens. |
| `Glassray setup: the sign-in ended before it was finished.` | 0 | The page was closed or timed out. Run the same command again; it opens the page again. |
| `Glassray setup: one step needs the person.` | 0 | The sign-in could not be opened from here (Windows, no `script`, SSH, no display). Give the person the one command. |
| `Glassray setup: the sign-in has not finished.` | 0 | Five runs waited and nobody signed in. Stop and ask the person. |
| `Glassray setup: not finished. Something went wrong.` | 1 | Something failed, or nothing works. Say what failed; retry at most once. |
| `Glassray setup cannot run here. Nothing was changed.` | 1 | Cloud session. Stop, and say where to run it. |
| `Glassray setup stopped before changing anything: Claude Code is too old.` | 1 | Run `claude update`, then the same command again. An agent given only the bare command usually asks the person first; the block gives it the one question to ask. |

The sign-in's own output is discarded, so no sign-in link or code reaches setup's output. Setup
remembers a sign-in in progress as a process id, a start time and a count of runs in
`~/.config/glassray/sign-ins/`, and removes the file once the connection is signed in. A second
run that starts while the first is still opening the sign-in waits on that one. The count starts
again after 15 minutes with no sign-in open.

An old Claude Code stops setup even when Codex is installed too: update it, or take it off your
`PATH`, and run setup again.

### Two organizations

```sh
npx @glassray/cli setup --org org_01ABC… --name glassray-acme
```

adds a second server at `https://app.glassray.ai/api/public/mcp?org=org_01ABC…`. The `org`
parameter pins that server to one organization: when you sign in to it, choose that organization,
and Glassray refuses the connection if the sign-in belongs to another one. An interactive run
asks whether you want this; `--yes` skips the question.

Without `--org`, an interactive run that gets a yes lists your organizations by name and lets
you pick one, type an id, or add nothing. For that it signs you in in the browser first (the
device grant `login` uses), only to read the list: no key is made or stored. It then offers a name
for the server made from the organization's (`glassray-acme`; the end of the id is added when
that name is taken): Enter keeps it, or type your own. The server is added for every repo on the
machine. The connection menu groups servers by agent and shows the organization, active project, and repo scope for each. A connection that does not work says why (for example, a key it needs is not set). Choose **Add an organization** to connect another one, **Remove a connection** to delete one from its agent, or **Done** to leave your connections as they are.
With `--no-login`, on a deployment that cannot list organizations, or when the sign-in does not
finish, it asks for the id and says where to find it.

Setup reads the current project through the agent’s saved connection. If a name is unavailable, setup displays a known ID or the sign-in status.

### More than one configuration of the same agent

`CLAUDE_CONFIG_DIR` and `CODEX_HOME` let you keep separate configurations of one agent, for
example a second account. Each has its own MCP servers and its own sign-ins, so setup connects
every one it finds:

- the one your shell uses now, and the agent's default;
- a used directory beside the default, such as `~/.claude-work` or `~/.codex-work`;
- a used directory that a shell startup file (`.zshrc`, `.bashrc`, fish's `config.fish`, …)
  assigns to the variable, for example inside a function or an alias.

A directory the agent has never been run with is left out. Setup shows each configuration under
the agent's name, for example `Claude Code (~/.claude-work)`, and you sign in once for each. Name
a directory that setup did not find with `--claude-home <dir>` or `--codex-home <dir>`. With
`--json`, `agents` has one entry per configuration, and `configDir` is its directory (`null` for
the default).

### Another deployment

Use `--endpoint <url>` or `GLASSRAY_APP_URL` to connect both agents to a different deployment.
Setup names the connection after its host (for example, `glassray-localhost`).

## Commands

```
glassray setup                 Connect Claude Code and Codex to Glassray over MCP
        --org <id>             Also add a server pinned to that organization
        --name <name>          The name of that server (default: glassray-<end of the id>)
        --yes                  Do not ask questions
        --no-login             Do not open the browser to sign in; print the steps instead
                               (also the case with --json, or when CI is set)
        --claude-home <dir>    Also set up this Claude Code configuration directory (repeatable)
        --codex-home <dir>     Also set up this Codex configuration directory (repeatable)

glassray login / logout        Pair this machine and store an org key, or clear it
glassray whoami                Which org and user the stored key resolves to
glassray token                 Print the stored org key on stdout (the `gh auth token` pattern)
glassray mcp add|remove        A key-authenticated Glassray server in .mcp.json
```

`glassray --help` prints the same reference.

## Keys are for CI

An interactive agent signs in with OAuth and needs no key. A runner or a script does:

```sh
glassray login                                  # once, on your machine
export GLASSRAY_TOKEN="$(glassray token)"       # then, wherever the agent runs
```

Send it as `Authorization: Bearer $GLASSRAY_TOKEN` to `https://app.glassray.ai/api/public/mcp`.
`glassray mcp add` writes that server into `.mcp.json` with the header as
`Bearer ${GLASSRAY_TOKEN}` (your AI client expands `${VAR}` from the environment), so the file
holds no secret and is safe to commit. Note that this adds a server with the plugin's URL, so in
that repo Claude Code will show it in place of the plugin's server.

## Global flags and environment

| Flag               | Env                | Meaning                                                                      |
| ------------------ | ------------------ | ---------------------------------------------------------------------------- |
| `--endpoint <url>` | `GLASSRAY_APP_URL` | Target deployment (default `https://app.glassray.ai`). `GLASSRAY_ENDPOINT` is a deprecated fallback. |
| `--api-key <key>`  | `GLASSRAY_TOKEN`   | Org key for CI/headless. Precedence: flag, then env, then stored credential. |
| `--json`           | (none)             | Machine output on stdout (status stays on stderr).                           |
| `--debug`          | (none)             | Verbose output and stack traces.                                             |

Other environment variables: `GLASSRAY_AUTH_API` overrides the authentication-service base
(defaults to `https://auth-api.glassray.ai`); `XDG_CONFIG_HOME` relocates the config directory;
`GLASSRAY_NO_UPDATE_CHECK` (also honors `NO_UPDATE_NOTIFIER` and `CI`) disables the npm update
check. `--no-telemetry` and `--port` are accepted and ignored, so old scripts still parse.

**Output discipline.** stdout is data (JSON and cards); stderr is status. Exit codes: `0` ok,
`1` handled failure, `2` the Glassray API was unreachable. Non-TTY sessions never prompt: a run
without a terminal prints what an agent should do next ([above](#when-a-coding-agent-runs-setup)).

## Where credentials live

The org key from `glassray login` is stored at `~/.config/glassray/credentials.json` (file
`0600`, directory `0700`, honoring `XDG_CONFIG_HOME`), keyed by endpoint so one machine can pair
with several deployments. `glassray logout` clears it locally; rotate or revoke server-side in the
dashboard.

## Retired commands

Earlier versions had more commands. Each still answers with one line saying it is retired and
what to use now, and exits with an error, so a script that still calls one fails loudly:

- `init`, `instrument`, `verify`, `detect`: the Glassray tracing skill does this now. Run
  `glassray setup`, then ask your agent to set up Glassray tracing.
- `connect`, `status`, `doctor`, `upgrade`: use the dashboard; update with
  `npm i -g @glassray/cli@latest`.
- `start`, `traces`, `flows`, `evals`, `deviations`, `experiments`, `fix`, `runs`, `stats`,
  `usage`, `pull`, `push`, `run`, `compare`, `check`, `link`: Glassray Coach, the local edition,
  was retired.

## Privacy

No source code leaves your machine, and the CLI sends no telemetry. The npm update check sends
only the package name in a single HTTPS request (opt out with `GLASSRAY_NO_UPDATE_CHECK=1`).

## Docs

- **[Set up with the CLI](https://glassray.ai/docs/cli/setup)**
- **[Connect over MCP](https://glassray.ai/docs/mcp-server)**: the server and its tools
- **[DEVELOPMENT.md](./DEVELOPMENT.md)**: contributing, layout, publishing

## License

[MIT](./LICENSE) © Glassray
