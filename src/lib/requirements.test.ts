import { describe, expect, it } from "vitest";
import {
  canOpenBrowser,
  CLAUDE_CODE_MIN_VERSION,
  claudeCodeTooOld,
  inCi,
  isCloudSession,
  nodeTooOld,
  olderThan,
} from "./requirements.js";

describe("claudeCodeTooOld", () => {
  it("calls a version below the minimum too old, and names both", () => {
    expect(claudeCodeTooOld("2.1.87 (Claude Code)")).toEqual({
      found: "2.1.87",
      minimum: CLAUDE_CODE_MIN_VERSION,
    });
    expect(claudeCodeTooOld("2.1.185 (Claude Code)")).not.toBeNull();
    expect(claudeCodeTooOld("1.9.999 (Claude Code)")).not.toBeNull();
  });

  it("passes the minimum itself and anything newer", () => {
    for (const line of ["2.1.186 (Claude Code)", "2.1.336 (Claude Code)", "2.2.0", "3.0.0 (Claude Code)"])
      expect(claudeCodeTooOld(line)).toBeNull();
  });

  it("never blocks a version it cannot read", () => {
    for (const line of ["", "version", "v1", "Claude Code (dev build)", "next"])
      expect(claudeCodeTooOld(line)).toBeNull();
  });

  it("reads the version from the line that starts with one, not from a warning before it", () => {
    expect(claudeCodeTooOld("warning: config schema 1.0.0 is deprecated\n2.1.200 (Claude Code)\n")).toBeNull();
    expect(claudeCodeTooOld("warning: see 9.9.9 notes\n2.1.87 (Claude Code)\n")).toMatchObject({
      found: "2.1.87",
    });
    expect(claudeCodeTooOld("note about 1.0.0 only\n")).toBeNull();
  });

  it("compares numbers, not text", () => {
    expect(olderThan("2.1.9", "2.1.10")).not.toBeNull();
    expect(olderThan("2.10.0", "2.9.5")).toBeNull();
  });
});

describe("nodeTooOld", () => {
  it("needs Node 20.6", () => {
    expect(nodeTooOld("18.19.0")).not.toBeNull();
    expect(nodeTooOld("20.5.1")).not.toBeNull();
    expect(nodeTooOld("20.6.0")).toBeNull();
    expect(nodeTooOld("26.13.1")).toBeNull();
  });
});

describe("isCloudSession", () => {
  it("is true only for the value Claude Code sets in a cloud session", () => {
    expect(isCloudSession({ CLAUDE_CODE_REMOTE: "true" })).toBe(true);
    expect(isCloudSession({})).toBe(false);
    expect(isCloudSession({ CLAUDE_CODE_REMOTE: "false" })).toBe(false);
    expect(isCloudSession({ CLAUDECODE: "1" })).toBe(false);
  });
});

describe("canOpenBrowser", () => {
  it("is false over SSH and on a Linux machine with no display", () => {
    expect(canOpenBrowser({}, "darwin")).toBe(true);
    expect(canOpenBrowser({ SSH_CONNECTION: "10.0.0.1 22 10.0.0.2 22" }, "darwin")).toBe(false);
    expect(canOpenBrowser({}, "linux")).toBe(false);
    expect(canOpenBrowser({ DISPLAY: ":0" }, "linux")).toBe(true);
    expect(canOpenBrowser({ WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe(true);
    expect(canOpenBrowser({}, "win32")).toBe(true);
  });
});

describe("inCi", () => {
  it("takes CI=false for not CI", () => {
    expect(inCi({})).toBe(false);
    expect(inCi({ CI: "true" })).toBe(true);
    expect(inCi({ CI: "1" })).toBe(true);
    for (const value of ["false", "0", "", "no"]) expect(inCi({ CI: value })).toBe(false);
  });
});
