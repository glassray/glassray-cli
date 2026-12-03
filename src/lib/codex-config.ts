import { createInterface } from "node:readline";
import type { GlassrayServer } from "./agent-mcp.js";
import { startAgent } from "./agent-process.js";
import { CliError } from "./errors.js";

interface ConfigSource {
  type: string;
  file?: string;
  profile?: string | null;
}
interface CodexConfig {
  config: { mcp_servers?: Record<string, unknown> };
  origins: Record<string, { name: ConfigSource }>;
  layers: {
    name: ConfigSource;
    version: string;
    config: { mcp_servers?: Record<string, unknown> };
  }[];
}

type Request = <T>(method: string, params: unknown) => Promise<T>;

async function withCodex<T>(
  run: (request: Request) => Promise<T>,
  inspect = false,
  home?: string,
): Promise<T> {
  const child = startAgent("codex", ["app-server"], false, home);
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (err: Error) => void; method: string }
  >();
  let nextId = 0;
  let stopped: Error | undefined;
  const stop = (err: Error) => {
    stopped = err;
    for (const handler of pending.values()) handler.reject(err);
    pending.clear();
  };
  const deadline = inspect
    ? setTimeout(() => {
        stop(new CliError("Codex connection lookup timed out"));
        child.kill();
      }, 10_000)
    : undefined;
  child.on("error", stop);
  child.stdin.on("error", stop);
  child.once("close", () => stop(new CliError("Codex stopped before replying")));
  child.stderr.resume();
  lines.on("line", (line) => {
    let reply;
    try {
      reply = JSON.parse(line);
    } catch {
      return;
    }
    const handler = pending.get(reply?.id);
    if (!handler) return;
    pending.delete(reply.id);
    if (reply.error)
      handler.reject(
        new CliError(
          `Codex could not complete ${handler.method} (error ${reply.error.code}); check the configuration and rerun setup`,
        ),
      );
    else handler.resolve(reply.result);
  });
  const request: Request = <R>(method: string, params: unknown) =>
    new Promise<R>((resolve, reject) => {
      if (stopped) return reject(stopped);
      const id = ++nextId;
      pending.set(id, { resolve: (data) => resolve(data as R), reject, method });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  try {
    await request("initialize", {
      clientInfo: { name: "glassray_setup", version: "1" },
      capabilities: { experimentalApi: inspect },
    });
    child.stdin.write('{"method":"initialized","params":{}}\n');
    return await run(request);
  } finally {
    clearTimeout(deadline);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

/**
 * Use Codex's config API so registering a URL and opening the OAuth browser
 * are separate operations. `codex mcp add --url` does both, even in scripts.
 * Write only a vacant user setting, against the version we just inspected.
 */
export const codexConfig = async (
  add?: { name: string; url: string },
  home?: string,
): Promise<CodexConfig> => {
  return withCodex(async (request) => {
    const config = await request<CodexConfig>("config/read", {
      includeLayers: true,
      cwd: process.cwd(),
    });
    if (add) {
      const user = config.layers.find((layer) => layer.name.type === "user" && !layer.name.profile);
      if (!user?.version || !user.name.file)
        throw new CliError("Codex did not return its user configuration");
      if (
        Object.hasOwn(config.config.mcp_servers ?? {}, add.name) ||
        Object.hasOwn(user.config.mcp_servers ?? {}, add.name)
      ) {
        throw new CliError(
          `Codex already has a setting for ${add.name}; rerun setup to read the current servers`,
        );
      }
      await request("config/value/write", {
        filePath: user.name.file,
        expectedVersion: user.version,
        keyPath: `mcp_servers.${add.name}`,
        value: { url: add.url },
        mergeStrategy: "replace",
      });
    }
    return config;
  }, false, home);
};

type Scope = NonNullable<GlassrayServer["context"]>;

/** An ephemeral thread owns the authenticated MCP clients. No model turn is started. */
export async function readCodexContexts(
  servers: GlassrayServer[],
  parse: (reply: unknown) => Scope | undefined,
  home?: string,
) {
  const contexts = new Map<string, Scope>();
  try {
    await withCodex(async (request) => {
      const cwd = process.cwd();
      const config = await request<CodexConfig>("config/read", { cwd, includeLayers: false });
      const targets = new Map(servers.map((server) => [server.name, server]));
      const enabled: string[] = [];
      const overrides: Record<
        string,
        { enabled: false } | { url: string; enabled_tools: string[] }
      > = Object.create(null);
      for (const [name, settings] of Object.entries(config.config.mcp_servers ?? {})) {
        const target = targets.get(name);
        if (
          target &&
          settings &&
          typeof settings === "object" &&
          "url" in settings &&
          settings.url === target.url &&
          !("command" in settings) &&
          !("enabled" in settings && settings.enabled === false)
        ) {
          enabled.push(name);
        } else {
          overrides[name] = { enabled: false };
        }
      }
      // The bundled plugin supplies a bare URL. Reuse its exact OAuth name and URL
      // in memory without activating unrelated plugins or running their hooks.
      for (const server of servers) {
        if (
          server.kind === "plugin" &&
          !Object.hasOwn(config.config.mcp_servers ?? {}, server.name)
        ) {
          overrides[server.name] = { url: server.url, enabled_tools: ["list_projects"] };
          enabled.push(server.name);
        }
      }
      if (!enabled.length) return;
      const { thread } = await request<{ thread: { id: string } }>("thread/start", {
        cwd,
        ephemeral: true,
        approvalPolicy: "never",
        sandbox: "read-only",
        config: { features: { hooks: false, plugins: false }, mcp_servers: overrides },
      });
      await Promise.all(
        enabled.map(async (name) => {
          try {
            const response = await request("mcpServer/tool/call", {
              threadId: thread.id,
              server: name,
              tool: "list_projects",
              arguments: {},
            });
            const context = parse(response);
            if (context) contexts.set(name, context);
          } catch {
            // A disconnected server does not invalidate another server's reply.
          }
        }),
      );
    }, true, home);
  } catch {
    // Older agents may not provide direct MCP calls. Preserve completed lookups.
  }
  return contexts;
}
