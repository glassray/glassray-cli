# Developing the glassray CLI

Contributor reference: running from a clone, layout, the self-contained rule, and publishing.
The user-facing docs live at [glassray.ai/docs/cli](https://glassray.ai/docs/cli/reference).

This package is **self-contained by design** — zero runtime dependencies (Node built-ins +
native `fetch` only) and no imports from outside this repo. Its only couplings are runtime
boundaries: HTTPS to the Glassray API (the key commands), and shelling out to the `claude` and `codex` CLIs
(`glassray setup`).

It's a **standalone npm package** with its own `package-lock.json` and CI — develop it with plain
`npm` from this directory.

## Commands

From the repo root (install once from the committed lockfile, then use the package scripts):

```sh
npm ci                 # reproducible install from package-lock.json (or `npm install`)

npm run dev            # tsx src/bin.ts — run straight from TypeScript
npm run build          # tsup → dist/bin.js (+ .map), shebang-marked executable
npm run typecheck      # tsc --noEmit
npm test               # vitest run — unit tests (*.test.ts alongside the source)
npm run lint           # eslint .

node dist/bin.js --help           # run the built binary locally
node dist/bin.js setup --endpoint http://localhost:3000   # point at a local Glassray
```

`tsup` (see `tsup.config.ts`) bundles the single entry `src/bin.ts` into one ESM file targeting
Node 20. There is nothing to inline (no external deps), so the config carries no `noExternal`.

## Layout

- `src/bin.ts` — the entry point: finds the command word + global flags, builds the shared
  `Context`, and dispatches. stdout = data, stderr = status; exit `0` ok · `1` handled failure ·
  `2` unreachable. A command that was retired answers from `lib/retired.ts` and fails.
- `src/commands/` — one file per command. Each parses its own args (global flags merged in via
  `parseCommand`), is idempotent, and speaks `--json`. `setup.ts` is the **installer**: it reads
  the servers in each installed agent, offers one organization picker, and registers the base
  and selected organization URLs. Each agent handles its own OAuth sign-in. Before any of that
  it checks where it runs and the Claude Code version (`lib/requirements.ts`). Run without a
  terminal, as a coding agent runs it, it starts the sign-in in the background
  (`lib/background-sign-in.ts`) and prints one of the blocks in `setup-output.ts`, which are
  written for an agent to act on.
  `login` / `logout` / `whoami` / `token` / `mcp` are the key route for CI.
- `src/lib/` — `agent-process.ts` runs the agent CLIs, `agent-homes.ts` finds each agent's
  configuration directories (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) so setup runs once per
  directory, `agent-mcp.ts` lists and adds MCP servers, and `codex-config.ts` uses the Codex app-server config API to register without
  opening OAuth. Other shared modules include
  `context.ts` (arg parsing + `Context`), `config.ts` (the `~/.config/glassray` credential store +
  endpoint resolution), `http.ts` (typed fetch wrappers for the REST API + the raw WorkOS device
  flow), `device-auth.ts` (RFC 8628 grant), `ui.ts` (the zero-dep branding kit + npm update
  check), `mcp-config.ts`, `prompt.ts`, `retired.ts`, `errors.ts`, and `types.ts` (see below).

## Trying setup with disposable agent configurations

Build the CLI, then run it from an empty directory so project settings do not affect the test.

```sh
cli="$PWD/dist/bin.js"
scratch=$(mktemp -d)
mkdir "$scratch/claude" "$scratch/codex"
(cd "$scratch" && CLAUDE_CONFIG_DIR="$scratch/claude" CODEX_HOME="$scratch/codex" node "$cli" setup --yes --no-login)
```

Setup also connects the other configuration directories it finds under your home directory. To
keep a trial away from all of them, give it a scratch home as well: `HOME="$scratch"`.

Without `--no-login` and without a terminal (`</dev/null`, or a pipe), setup starts the sign-in
in the background and opens your browser, as it does for a coding agent. On macOS Claude Code
keeps MCP sign-ins in the keychain, and a scratch home has none, so a sign-in there cannot be
saved until you give it one:

```sh
HOME="$scratch" sh -c 'security create-keychain -p "" login.keychain-db &&
  security default-keychain -s login.keychain-db && security unlock-keychain -p "" login.keychain-db'
```

To see the three stops without changing anything: `CLAUDE_CODE_REMOTE=true` for the cloud
session, and a `claude` first on `PATH` that prints an old version for `--version`.

## The REST contract (`src/lib/types.ts`)

The Glassray public REST contract is defined **locally** as plain TypeScript interfaces, so the
package stays dependency-free. **`types.ts` is kept in sync with the API by hand** — when the
contract changes, update `types.ts` to match; there is no build-time check that catches drift.
The runtime call paths themselves live in `src/lib/http.ts`.

## Environment variables

Everything has a working default. See the [README](./README.md#global-flags-and-environment) for
the full table — the key ones for local dev:

| Variable | Default | What it does |
| --- | --- | --- |
| `GLASSRAY_APP_URL` | `https://app.glassray.ai` | Glassray deployment to target (or `--endpoint`). `GLASSRAY_ENDPOINT` still works as a deprecated fallback (now reserved for the SDK's ingest endpoint). |
| `GLASSRAY_TOKEN` | — | Org key for CI/headless (or `--api-key`). Distinct from the SDK's `GLASSRAY_API_KEY`. |
| `GLASSRAY_AUTH_API` | `https://auth-api.glassray.ai` | Auth-service device-grant base (WorkOS Authentication API domain, a CNAME fronting `api.workos.com`; override to point at another host). |
| `GLASSRAY_NO_UPDATE_CHECK` | — | Disable the npm update check (also honors `NO_UPDATE_NOTIFIER`, `CI`). |
| `XDG_CONFIG_HOME` | `~/.config` | Relocates the credential + update-check directory. |

## Publishing

Published to npm as [`@glassray/cli`](https://www.npmjs.com/package/@glassray/cli) with a
`glassray` bin. `dist/` is a build artifact (gitignored), so the `prepack` script runs `tsup`
before packing — the published tarball always carries a fresh build. The `files` allowlist ships
`dist/bin.js` (the sourcemap is excluded — nothing loads it at runtime), `README.md`,
`DEVELOPMENT.md`, and `LICENSE`; verify with:

```sh
npm pack --dry-run
```

The release wiring is in place (mirroring the SDK's approach):

- **`npm run release`** (`release-it`, see `.release-it.json`) — run locally by a maintainer:
  gate (`typecheck` + `lint`), bump the version, `npm run build`, commit `chore: release
  v<version>`, tag `v<version>`, push `--follow-tags`, and open a GitHub release. It does **not**
  publish to npm. Dry-run first with `npm run release:dry`.
- **`.github/workflows/release.yml`** — the pushed `v*` tag triggers it: re-run the gates, then
  `npm publish --provenance` via **npm trusted publishing (OIDC)** — no npm token anywhere.
- **`.github/workflows/ci.yml`** — build + lint + typecheck on Node 20/22/24 for every push/PR,
  from the committed `package-lock.json`.

One-time setup before the first publish: **claim the `@glassray/cli` npm name**, and
configure the package for **npm trusted publishing** pointing at this repo + `release.yml`
(until then, `release.yml` is inert scaffolding).

Smoke-test a release in a clean directory: `npx @glassray/cli@latest --help`.
