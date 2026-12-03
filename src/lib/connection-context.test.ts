import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { startAgent } from "./agent-process.js";
import {
  parseConnectionContext,
  loadConnectionContexts,
  type ConnectionCache,
} from "./connection-context.js";
import { connectionLines } from "../commands/setup.js";
import type { GlassrayServer } from "./agent-mcp.js";

vi.mock("./agent-process.js", async (original) => ({
  ...(await original<typeof import("./agent-process.js")>()),
  startAgent: vi.fn(),
}));

const server: GlassrayServer = {
  name: "glassray-vera",
  kind: "manual",
  url: "https://app.glassray.ai/api/public/mcp",
  needsSignIn: false,
  scope: "user",
};
const projects = [
  { id: "proj_one", name: "Development", current: false },
  { id: "proj_two", name: "Production", current: true },
];
const result = (body: unknown) => ({ content: [{ type: "text", text: JSON.stringify(body) }] });

describe("existing server context", () => {
  it("uses the marked project, including for a connection with an unpinned URL", () => {
    const context = parseConnectionContext(
      result({ projects, organization: { id: "org_vera", name: "Vera" } }),
    );
    expect(connectionLines({ ...server, context })).toEqual([
      "glassray-vera  ·  in every repo",
      "  Org: Vera   Project: Production",
    ]);
  });

  it("can display the current project from an older deployment without an organization name", () => {
    const context = parseConnectionContext(result({ projects }));
    expect(connectionLines({ ...server, context })[1]).toBe(
      "  Org: unavailable   Project: Production",
    );
  });

  it("keeps configuration pins and distinguishes sign-in from an unavailable lookup", () => {
    expect(connectionLines({ ...server, organizationId: "org_vera", needsSignIn: true })[1]).toBe(
      "  Org: org_vera   Project: sign-in needed",
    );
    expect(connectionLines({ ...server, projectPin: "proj_two" })[1]).toBe(
      "  Org: unavailable   Project: proj_two",
    );
  });

  it("drops control characters and declines ambiguous or failed results", () => {
    const context = parseConnectionContext(
      result({ projects, organization: { id: "org_vera", name: "Vera\n\u202eTeam" } }),
    );
    expect(context?.organization?.name).toBe("Vera  Team");
    expect(
      parseConnectionContext(result({ projects: projects.map((p) => ({ ...p, current: true })) })),
    ).toBeUndefined();
    expect(parseConnectionContext({ ...result({ projects }), isError: true })).toBeUndefined();
  });
});

describe.each(["claude", "codex"] as const)("%s saved connections", (agent) => {
  it("matches out-of-order replies, preserves healthy rows on timeout and reuses the opening inventory", async () => {
    const inventory = (): GlassrayServer[] =>
      ["slow", "aai", "vera", "new"].map((name) => ({
        ...server,
        name,
        needsSignIn: name === "new",
      }));
    let allRequested!: () => void;
    const ready = new Promise<void>((resolve) => {
      allRequested = resolve;
    });
    const calls: string[] = [];
    const exchanges: string[] = [];
    vi.mocked(startAgent)
      .mockReset()
      .mockImplementation(() => {
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: vi.fn(),
        });
        let delayed: (() => void) | undefined;
        const names = inventory().map((s) => s.name);
        child.stdin.on("data", (chunk) => {
          const msg = JSON.parse(chunk.toString());
          const method = agent === "claude" ? msg.request.subtype : msg.method;
          exchanges.push(method);
          const reply = (data: unknown) =>
            child.stdout.write(
              JSON.stringify(
                agent === "claude"
                  ? {
                      type: "control_response",
                      response: { request_id: msg.request_id, subtype: "success", response: data },
                    }
                  : { id: msg.id, result: data },
              ) + "\n",
            );
          if (method === "initialize") reply({});
          if (method === "mcp_status")
            reply({
              mcpServers: names.map((name) => ({
                name,
                status: "connected",
                config: { url: server.url },
              })),
            });
          if (method === "config/read")
            reply({
              config: {
                mcp_servers: Object.fromEntries(names.map((name) => [name, { url: server.url }])),
              },
            });
          if (method === "thread/start") reply({ thread: { id: "fixture" } });
          if (method !== "mcp_call" && method !== "mcpServer/tool/call") return;
          const name =
            agent === "claude"
              ? /^mcp__(\w+)__list_projects$/.exec(msg.request.tool)?.[1]
              : msg.params.threadId === "fixture" && msg.params.tool === "list_projects"
                ? msg.params.server
                : undefined;
          calls.push(name);
          if (calls.length === 3) allRequested();
          const respond = () =>
            reply(
              result({
                organization: { id: "org_" + name, name },
                projects: [{ id: "proj_" + name, name, current: true }],
              }),
            );
          if (name === "aai") delayed = respond;
          if (name === "vera") {
            respond();
            delayed?.();
          }
          if (name === "new") respond();
        });
        return child as unknown as ReturnType<typeof startAgent>;
      });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const cache: ConnectionCache = new Map();
      const opening = inventory();
      const lookup = loadConnectionContexts(agent, opening, cache);
      await ready;
      await vi.advanceTimersByTimeAsync(10_000);
      await lookup;
      expect(exchanges).toEqual(
        agent === "claude"
          ? ["initialize", "mcp_status", "mcp_call", "mcp_call", "mcp_call"]
          : [
              "initialize",
              "initialized",
              "config/read",
              "thread/start",
              "mcpServer/tool/call",
              "mcpServer/tool/call",
              "mcpServer/tool/call",
            ],
      );
      expect(calls).toEqual(["slow", "aai", "vera"]);
      expect(opening.map((s) => s.context?.organization?.id)).toEqual([
        undefined,
        "org_aai",
        "org_vera",
        undefined,
      ]);

      const verified = inventory();
      verified[3]!.needsSignIn = false;
      await loadConnectionContexts(agent, verified, cache);
      expect(calls).toEqual(["slow", "aai", "vera", "new"]);
      expect(verified.map((s) => s.context?.project.id)).toEqual([
        undefined,
        "proj_aai",
        "proj_vera",
        "proj_new",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
