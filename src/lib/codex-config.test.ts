import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { startAgent } from "./agent-process.js";
import { codexConfig } from "./codex-config.js";

vi.mock("./agent-process.js", () => ({ startAgent: vi.fn() }));

function configServer(occupied: boolean) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const name = { type: "user", file: "/fixture/config.toml" };
  const config = { mcp_servers: occupied ? { glassray: { url: "https://existing.example" } } : {} };
  const writes: unknown[] = [];
  stdin.on("data", (chunk) => {
    const { id, method, params } = JSON.parse(chunk.toString());
    if (!id) return;
    if (method === "config/value/write") writes.push(params);
    const result =
      method === "config/read"
        ? { config, origins: {}, layers: [{ name, config, version: "version-at-read" }] }
        : {};
    stdout.write(JSON.stringify({ id, result }) + "\n");
  });
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  vi.mocked(startAgent).mockReturnValue(child as unknown as ReturnType<typeof startAgent>);
  return writes;
}

it("writes only the new MCP setting using the user layer's file and version", async () => {
  const writes = configServer(false);
  const url = "https://glassray.example/api/public/mcp";
  await codexConfig({ name: "glassray", url });
  expect(writes).toEqual([
    {
      filePath: "/fixture/config.toml",
      expectedVersion: "version-at-read",
      keyPath: "mcp_servers.glassray",
      value: { url },
      mergeStrategy: "replace",
    },
  ]);
});

it("refuses to overwrite a name registered since the agent was listed", async () => {
  const writes = configServer(true);
  await expect(codexConfig({ name: "glassray", url: "https://glassray.example" })).rejects.toThrow(
    "already has a setting",
  );
  expect(writes).toEqual([]);
});
