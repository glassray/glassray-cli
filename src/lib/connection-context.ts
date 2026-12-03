import { readCodexContexts } from "./codex-config.js";
import { startAgent, type Agent } from "./agent-process.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { isOrgId, type GlassrayServer } from "./agent-mcp.js";

type ConnectionContext = NonNullable<GlassrayServer["context"]>;
const PROJECT_ID = /^proj_[a-zA-Z0-9]+$/;

const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function label(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  return v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim() || undefined;
}

/** Older deployments return the active project without the organization object. */
export function parseConnectionContext(result: unknown): ConnectionContext | undefined {
  if (!record(result) || result.isError || !Array.isArray(result.content)) return;
  for (const item of result.content) {
    if (item?.type !== "text" || typeof item.text !== "string") continue;
    let body: unknown;
    try {
      body = JSON.parse(item.text);
    } catch {
      continue;
    }
    if (!record(body) || !Array.isArray(body.projects)) continue;
    const active = body.projects.filter((p) => record(p) && p.current === true);
    if (active.length !== 1) continue;
    const project = active[0];
    if (typeof project.id !== "string" || !PROJECT_ID.test(project.id)) continue;
    const org = body.organization;
    const organization =
      record(org) && typeof org.id === "string" && isOrgId(org.id)
        ? { id: org.id, name: label(org.name) }
        : undefined;
    return { project: { id: project.id, name: label(project.name) }, organization };
  }
}

/** Claude Code turns punctuation in an MCP server name (including plugin colons) into underscores. */
const toolPrefix = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, "_");

/**
 * Use Claude's authenticated MCP clients over its SDK control channel. Only control
 * requests are sent, never a user message or model turn. An older binary, a failed
 * server or a timeout leaves that entry without live context.
 */
async function readClaudeContexts(
  targets: GlassrayServer[],
  home?: string,
): Promise<Map<string, ConnectionContext>> {
  const contexts = new Map<string, ConnectionContext>();
  if (!targets.length) return contexts;
  const settings = {
    disableAllHooks: true,
    // Claude resolves plugin server aliases after applying this URL allowlist.
    allowedMcpServers: [...new Set(targets.map((s) => s.url))].map((serverUrl) => ({ serverUrl })),
  };
  let temp: string | undefined;
  try {
    let settingsArg = JSON.stringify(settings);
    if (process.platform === "win32") {
      // Pass a file to the .cmd shim so JSON and URL characters never reach cmd.exe.
      temp = await mkdtemp(join(tmpdir(), "glassray-setup-"));
      settingsArg = join(temp, "settings.json");
      await writeFile(settingsArg, JSON.stringify(settings), { mode: 0o600 });
    }
    const child = startAgent(
      "claude",
      [
        "-p",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--no-session-persistence",
        "--permission-mode",
        "dontAsk",
        "--tools",
        "",
        "--settings",
        settingsArg,
      ],
      false,
      home,
    );
    child.stderr.resume();
    return await new Promise<Map<string, ConnectionContext>>((resolve) => {
      const input = createInterface({ input: child.stdout });
      const pending = new Map<string, GlassrayServer>();
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        clearTimeout(retry);
        input.close();
        child.stdin.end();
        child.kill();
        resolve(contexts);
      };
      const timeout = setTimeout(finish, 10_000);
      let retry: ReturnType<typeof setTimeout>;
      const send = (id: string, request: object): void => {
        child.stdin.write(
          JSON.stringify({ type: "control_request", request_id: id, request }) + "\n",
        );
      };
      const status = (): void => send("status", { subtype: "mcp_status" });
      const waiting = new Set(targets);
      child.once("error", finish);
      child.once("close", finish);
      child.stdin.on("error", finish);
      input.on("line", (line) => {
        if (finished || !line.startsWith("{")) return;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (event?.type !== "control_response") return;
        const reply = event.response;
        if (!reply) return;
        if (reply.request_id === "init") {
          if (reply.subtype !== "success") return finish();
          status();
        } else if (reply.request_id === "status") {
          const entries = reply.response?.mcpServers;
          if (!Array.isArray(entries)) return finish();
          for (const server of waiting) {
            const entry = entries.find((e) => e?.name === server.name);
            if (!entry || entry.status === "pending") continue;
            waiting.delete(server);
            // Match both the local alias and exact endpoint. A normalized tool name
            // can collide with a different alias, so leave ambiguous rows unresolved.
            const prefix = toolPrefix(server.name);
            if (
              entry.config?.url !== server.url ||
              !["connected", "cached"].includes(entry.status) ||
              entries.some(
                (e) =>
                  typeof e?.name === "string" &&
                  e.name !== server.name &&
                  toolPrefix(e.name) === prefix,
              )
            )
              continue;
            const id = "context:" + server.name;
            pending.set(id, server);
            send(id, {
              subtype: "mcp_call",
              tool: "mcp__" + prefix + "__list_projects",
              arguments: {},
            });
          }
          if (waiting.size) retry = setTimeout(status, 250);
        } else {
          const server = pending.get(reply.request_id);
          if (!server) return;
          pending.delete(reply.request_id);
          const context = parseConnectionContext(reply.response);
          if (context) contexts.set(server.name, context);
        }
        if (!waiting.size && !pending.size) finish();
      });
      send("init", { subtype: "initialize" });
    });
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}

/** One agent's lookup results for this setup run, including unavailable connections. */
export type ConnectionCache = Map<string, Pick<GlassrayServer, "context" | "attention">>;

function connectionKey(server: GlassrayServer): string {
  return JSON.stringify([
    server.name,
    server.url,
    server.kind,
    server.scope,
    server.organizationId,
    server.projectPin,
    server.needsSignIn,
    server.attention,
  ]);
}

/** A context lookup is optional. A client without the control API still supports setup. */
export async function loadConnectionContexts(
  agent: Agent,
  servers: GlassrayServer[],
  cache?: ConnectionCache,
  home?: string,
): Promise<void> {
  const keys = new Map<GlassrayServer, string>();
  for (const server of servers) {
    if (server.needsSignIn || (agent === "claude" && server.attention)) continue;
    if (
      agent === "claude" &&
      servers.some(
        (other) => other !== server && toolPrefix(other.name) === toolPrefix(server.name),
      )
    )
      continue;
    const key = connectionKey(server);
    const prior = cache?.get(key);
    if (prior) {
      if (prior.context) server.context = prior.context;
      if (!prior.attention) delete server.attention;
    } else {
      keys.set(server, key);
    }
  }
  const targets = [...keys.keys()];
  if (!targets.length) return;
  try {
    const contexts =
      agent === "claude"
        ? await readClaudeContexts(targets, home)
        : await readCodexContexts(targets, parseConnectionContext, home);
    for (const server of targets) {
      const context = contexts.get(server.name);
      if (
        !context ||
        (server.organizationId &&
          context.organization &&
          context.organization.id !== server.organizationId) ||
        (server.projectPin && context.project.id !== server.projectPin)
      )
        continue;
      server.context = context;
      if (agent === "codex") delete server.attention;
    }
  } catch {
    // Keep names unavailable when the agent is offline or uses an older protocol.
  } finally {
    if (cache)
      for (const [server, key] of keys) {
        cache.set(key, { context: server.context, attention: server.attention });
      }
  }
}
