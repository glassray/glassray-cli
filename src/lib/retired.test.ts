import { describe, expect, it } from "vitest";
import { retiredMessage } from "./retired.js";

describe("retiredMessage", () => {
  it("explains a retired command and what to use now", () => {
    expect(retiredMessage("check")).toMatch(/`glassray check` was retired: .*Coach/);
    expect(retiredMessage("instrument")).toContain("glassray setup");
    expect(retiredMessage("upgrade")).toContain("npm i -g @glassray/cli@latest");
  });

  it("has nothing to say about a current or unknown command", () => {
    expect(retiredMessage("setup")).toBeNull();
    expect(retiredMessage("login")).toBeNull();
    expect(retiredMessage("nonsense")).toBeNull();
    // Not fooled by names every object has.
    expect(retiredMessage("toString")).toBeNull();
  });
});
