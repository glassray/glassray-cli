import { describe, expect, it } from "vitest";
import { parseConnectionContext } from "./connection-context.js";
import { connectionLines } from "../commands/setup.js";
import type { GlassrayServer } from "./agent-mcp.js";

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
