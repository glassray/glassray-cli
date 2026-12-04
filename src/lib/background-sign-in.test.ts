import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSignIn,
  MAX_RUNS,
  signInNameIsPlain,
  signInRunning,
  startSignIn,
  underTerminal,
} from "./background-sign-in.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn(), execFileSync: vi.fn() }));

/** A process id that is running (this test) and one that is not. */
const RUNNING = process.pid;
const GONE = 2 ** 22 - 3;

/** What `spawn` hands back: a child that starts, or one whose command is missing. */
const child = (pid: number | undefined) => {
  const emitter = new EventEmitter() as EventEmitter & { pid?: number; unref: () => void };
  emitter.pid = pid;
  emitter.unref = () => {};
  queueMicrotask(() => emitter.emit(pid === undefined ? "error" : "spawn", new Error("ENOENT")));
  return emitter as never;
};

const key = { agent: "claude" as const, home: "", name: "glassray" };
let config: string;
const previous = process.env.XDG_CONFIG_HOME;

beforeEach(() => {
  vi.clearAllMocks();
  // What `ps` says the running process is: a sign-in, unless a test says otherwise.
  vi.mocked(execFileSync).mockReturnValue("script -q /dev/null claude mcp login glassray\n" as never);
  config = mkdtempSync(join(tmpdir(), "glassray-sign-in-"));
  process.env.XDG_CONFIG_HOME = config;
});
afterEach(() => {
  rmSync(config, { recursive: true, force: true });
  if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = previous;
});

describe("underTerminal", () => {
  it("passes the command as arguments on macOS and as one quoted string on Linux", () => {
    expect(underTerminal(["claude", "mcp", "login", "glassray"], "darwin")).toEqual([
      "script",
      ["-q", "/dev/null", "claude", "mcp", "login", "glassray"],
    ]);
    expect(underTerminal(["claude", "mcp", "login", "it's"], "linux")).toEqual([
      "script",
      ["-qec", "claude mcp login 'it'\\''s'", "/dev/null"],
    ]);
  });

  it("has nothing to offer on Windows", () => {
    expect(underTerminal(["claude", "mcp", "login", "glassray"], "win32")).toBeNull();
  });
});

describe("startSignIn", () => {
  it("starts the agent's sign-in detached, with nothing connected to its output", async () => {
    vi.mocked(spawn).mockReturnValue(child(RUNNING));
    expect((await startSignIn(key)).kind).toBe("started");
    const [, args, options] = vi.mocked(spawn).mock.calls[0]!;
    // Arguments on macOS, one string on Linux: the same command either way.
    expect((args as string[]).join(" ")).toContain("claude mcp login glassray");
    expect(options).toMatchObject({ detached: true, stdio: "ignore" });
    expect(signInRunning(key)).toBe(true);
  });

  it("joins a sign-in that is still open instead of opening another", async () => {
    vi.mocked(spawn).mockReturnValue(child(RUNNING));
    await startSignIn(key);
    expect((await startSignIn(key)).kind).toBe("running");
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("starts again when the earlier one ended, and stops after several runs", async () => {
    vi.mocked(spawn).mockImplementation(() => child(GONE));
    for (let run = 1; run <= MAX_RUNS; run++) expect((await startSignIn(key)).kind).toBe("started");
    expect((await startSignIn(key)).kind).toBe("too-many");
    expect(spawn).toHaveBeenCalledTimes(MAX_RUNS);
    expect(signInRunning(key)).toBe(false);
  });

  it("counts waiting runs too, so a sign-in nobody finishes is not waited on for ever", async () => {
    vi.mocked(spawn).mockReturnValue(child(RUNNING));
    await startSignIn(key);
    for (let run = 2; run <= MAX_RUNS; run++) expect((await startSignIn(key)).kind).toBe("running");
    expect((await startSignIn(key)).kind).toBe("too-many");
  });

  it("does not take a reused process id for the sign-in", async () => {
    vi.mocked(spawn).mockImplementation(() => child(RUNNING));
    await startSignIn(key);
    // The sign-in ended and the system gave its process id to something else.
    vi.mocked(execFileSync).mockReturnValue("/usr/bin/some-other-program\n" as never);
    expect(signInRunning(key)).toBe(false);
    expect((await startSignIn(key)).kind).toBe("started");
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("lets a second run that arrives while the first is starting wait instead of opening another", async () => {
    // The first run has claimed the connection (its file exists) but has not started the sign-in yet.
    vi.mocked(spawn).mockImplementation(() => {
      void startSignIn(key).then((second) => expect(second.kind).toBe("running"));
      return child(RUNNING);
    });
    expect((await startSignIn(key)).kind).toBe("started");
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("does not hand a name that could be read as an option to the sign-in command", async () => {
    expect(signInNameIsPlain("plugin:glassray:glassray")).toBe(true);
    expect(signInNameIsPlain("glassray-acme_2")).toBe(true);
    for (const name of ["--help", "-x", "a;rm", "a b", "$(x)", ""]) expect(signInNameIsPlain(name)).toBe(false);
    expect((await startSignIn({ ...key, name: "--no-browser" })).kind).toBe("unsupported");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("says so when there is no way to start one", async () => {
    vi.mocked(spawn).mockReturnValue(child(undefined));
    expect((await startSignIn(key)).kind).toBe("unsupported");
    expect(signInRunning(key)).toBe(false);
  });

  it("remembers only a process id and counters, and forgets them when cleared", async () => {
    vi.mocked(spawn).mockReturnValue(child(RUNNING));
    await startSignIn(key);
    const dir = join(config, "glassray", "sign-ins");
    const [file] = readdirSync(dir);
    expect(Object.keys(JSON.parse(readFileSync(join(dir, file!), "utf8"))).sort()).toEqual([
      "pid",
      "runs",
      "startedAt",
    ]);
    clearSignIn(key);
    expect(readdirSync(dir)).toEqual([]);
    expect(signInRunning(key)).toBe(false);
  });

  it("keeps separate sign-ins for separate configuration directories", async () => {
    vi.mocked(spawn).mockReturnValue(child(RUNNING));
    await startSignIn(key);
    expect(signInRunning({ ...key, home: "/home/me/.claude-work" })).toBe(false);
  });
});
