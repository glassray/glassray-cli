# Developing the glassray CLI

Contributor reference: running from a clone, layout, the self-contained rule, and publishing.
The user-facing docs live at [glassray.ai/docs/cli](https://glassray.ai/docs/cli/reference).

This package is **self-contained by design** — zero runtime dependencies (Node built-ins +
native `fetch` only) and no imports from outside this repo. Its only couplings are runtime
boundaries: HTTPS to the Glassray API (the key commands), and shelling out to the `claude` CLI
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
  what Claude Code has (`claude plugin list --json`, `claude mcp list`), installs or updates the
  Glassray plugin, optionally adds a server pinned to an organization, and prints the next steps.
  Its decisions (`pluginActionFor`, `signInTargetFor`) are pure functions, tested without the
  binary. `login` / `logout` / `whoami` / `token` / `mcp` are the key route for CI.
- `src/lib/` — the shared machinery: `claude-code.ts` (running `claude` and parsing its output),
  `context.ts` (arg parsing + `Context`), `config.ts` (the `~/.config/glassray` credential store +
  endpoint resolution), `http.ts` (typed fetch wrappers for the REST API + the raw WorkOS device
  flow), `device-auth.ts` (RFC 8628 grant), `ui.ts` (the zero-dep branding kit + npm update
  check), `mcp-config.ts`, `prompt.ts`, `retired.ts`, `errors.ts`, and `types.ts` (see below).

## Trying `setup` without touching your own Claude Code

`setup` changes Claude Code's configuration (plugins and MCP servers). Point it at a throwaway
config directory while developing:

```sh
export CLAUDE_CONFIG_DIR="$(mktemp -d)"
node dist/bin.js setup --yes
claude mcp list            # what it left behind, in the throwaway config
```

Why a hand-added server matters: Claude Code hides a plugin's MCP server when a server added by
hand has the same URL, whatever its headers. A URL with a different query string (`?org=`) is a
different server, so both are listed. `parseMcpList` classifies servers accordingly.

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
