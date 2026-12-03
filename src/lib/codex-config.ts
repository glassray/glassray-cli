import { createInterface } from "node:readline";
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

/**
 * Use Codex's config API so registering a URL and opening the OAuth browser
 * are separate operations. `codex mcp add --url` does both, even in scripts.
 * Write only a vacant user setting, against the version we just inspected.
 */
export const codexConfig = async (add?: { name: string; url: string }): Promise<CodexConfig> => {
  const child = startAgent("codex", ["app-server"]);
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  let id = 0;
  let error: Error | undefined;
  child.on("error", (err) => {
    error = err;
  });
  child.stdin.on("error", (err) => {
    error = err;
  });
  child.stderr.resume(); // Never print config values or startup diagnostics containing credentials.
  const request = async <T>(method: string, params: unknown): Promise<T> => {
    child.stdin.write(JSON.stringify({ id: ++id, method, params }) + "\n");
    for (;;) {
      const line = await replies.next();
      if (line.done) throw new CliError(error?.message ?? `Codex stopped during ${method}`);
      const reply = JSON.parse(line.value);
      if (reply.id !== id) continue;
      if (reply.error)
        throw new CliError(
          `Codex could not complete ${method} (error ${reply.error.code}); check the configuration and rerun setup`,
        );
      return reply.result as T;
    }
  };
  try {
    await request("initialize", { clientInfo: { name: "glassray_setup", version: "1" } });
    child.stdin.write('{"method":"initialized","params":{}}\n');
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
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
  }
};
