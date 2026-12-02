![Glassray](https://glassray.ai/docs/images/glassray_cover.jpeg)

# @glassray/cli

[![npm](https://img.shields.io/npm/v/@glassray/cli.svg)](https://www.npmjs.com/package/@glassray/cli)

The installer for [Glassray](https://glassray.ai): one command puts Glassray into your coding
agent.

```sh
npx @glassray/cli setup
```

It installs the [Glassray plugin](https://github.com/glassray/agent-plugin) into Claude Code,
which brings the Glassray MCP server and the skills (set up tracing, investigate traces, build and
calibrate evaluators, test a fix). Then it tells you which server to sign in to and what to ask
your agent first. Your agent does the rest.

## What `setup` does

Requires **Node 20.6+** and [Claude Code](https://claude.com/claude-code) on your PATH.

1. Finds Claude Code and looks at the Glassray MCP servers it already has.
2. Installs the plugin, or updates it when it is already there:
   `claude plugin marketplace add glassray/agent-plugin`, then
   `claude plugin install glassray@glassray-skills`.
3. Optionally adds a second server pinned to another organization (see below).
4. Signs you in: it runs `claude mcp login plugin:glassray:glassray`, so your browser opens on
   Glassray's sign-in. Sign in or sign up, pick the organization and the project, and you are
   done. It does the same for a pinned server it just added, and skips any server you are
   already signed in to.
5. Prints the last step: open Claude Code and ask it what you need, with an example for each
   of the five things people do with it (set up tracing, investigate recent issues, measure a
   known issue, make a fix, check a fix will work).

The sign-in only runs with a person at the terminal. In a script, with `--json`, or with
`--no-login`, `setup` prints the steps instead: `/mcp` in Claude Code, or
`claude mcp login <server>`.

It writes the server URL only. **No key is written anywhere**: sign-in is OAuth, in Claude Code.
Running it again is safe; it updates the plugin and changes nothing else.

Without Claude Code it installs nothing, prints the same result by hand for Codex and other
agents, and exits with an error.

### If you already added a Glassray server by hand

Claude Code hides a plugin's MCP server when a server you added yourself uses the same URL.
`setup` tells you when that is the case, names the server you will sign in to, and shows the
command that removes your entry if you would rather use the plugin's server.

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
device grant `login` uses), only to read the list: no key is made or stored. The server is named
after the organization (`glassray-acme`; the end of the id is added when that name is taken).
With `--no-login`, on a deployment that cannot list organizations, or when the sign-in does not
finish, it asks for the id and says where to find it.

`setup` cannot tell which organization an unpinned server is signed in to (that lives in Claude
Code), so it never guesses.

### Another deployment

With `--endpoint <url>` (or `GLASSRAY_APP_URL`) `setup` still installs the plugin for its skills,
but the plugin's own server always points at `https://app.glassray.ai`. So it also adds a server
for that deployment, named after its host (`glassray-localhost`), and tells you to sign in to
that one.

## Commands

```
glassray setup                 Install or update the Glassray plugin in Claude Code
        --org <id>             Also add a server pinned to that organization
        --name <name>          The name of that server (default: glassray-<end of the id>)
        --yes                  Do not ask questions
        --no-login             Do not open the browser to sign in; print the steps instead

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
`1` handled failure, `2` the Glassray API was unreachable. Non-TTY sessions never prompt.

## Where credentials live

The org key from `glassray login` is stored at `~/.config/glassray/credentials.json` (file
`0600`, directory `0700`, honoring `XDG_CONFIG_HOME`), keyed by endpoint so one machine can pair
with several deployments. `glassray logout` clears it locally; rotate or revoke server-side in the
dashboard.

## Retired commands

Earlier versions had more commands. Each still answers with one line saying it is retired and
what to use now, and exits with an error, so a script that still calls one fails loudly:

- `init`, `instrument`, `verify`, `detect`: the plugin's tracing skill does this now. Run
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
- **[Connect over MCP](https://glassray.ai/docs/mcp-server)**: the plugin, the server and its tools
- **[DEVELOPMENT.md](./DEVELOPMENT.md)**: contributing, layout, publishing

## License

[MIT](./LICENSE) © Glassray
