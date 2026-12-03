import { emitKeypressEvents, type Key } from "node:readline";
import { CliError } from "./errors.js";
import { pick } from "./prompt.js";
import { bold, dim, MODE_ERR, paintErr, PALETTE, renderMark, spinner } from "./ui.js";

/** Braille frames for the loading line, matching the inline spinner. */
const LOADING_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Paint one full-screen setup frame: the mark and title, dimmed lines, the body, a footer. */
const drawFrame = (
  title: string,
  lines: string[],
  body: string[],
  footer: string,
  contentWidth: number,
): void => {
  const { stderr } = process;
  const pad = " ".repeat(
    Math.max(2, Math.floor(((stderr.columns ?? 80) - Math.max(58, contentWidth)) / 2)),
  );
  const block = renderMark(MODE_ERR).map(
    (line, i) => pad + line + (i === 2 ? "  " + bold(title, MODE_ERR) : ""),
  );
  block.push(...lines.map((line) => pad + dim(line, MODE_ERR)), "");
  block.push(...body.map((line) => pad + line));
  const rows = stderr.rows ?? 24;
  const top = Math.max(0, Math.floor((rows - block.length - 3) / 2));
  const bottom = Math.max(0, rows - top - block.length - 3);
  stderr.write(
    "\x1b[H\x1b[2J" +
      [
        dim("  $ glassray setup", MODE_ERR),
        ...Array<string>(top).fill(""),
        ...block,
        ...Array<string>(bottom).fill(""),
        "  " + dim(footer, MODE_ERR),
      ].join("\n"),
  );
};

/** Whether the full-screen setup view fits this terminal; otherwise setup falls back to plain lines. */
const fullScreen = (contentWidth: number, height: number): boolean => {
  const { stdin, stderr } = process;
  return (
    stderr.isTTY === true &&
    process.env.TERM !== "dumb" &&
    typeof stdin.setRawMode === "function" &&
    contentWidth + 6 <= (stderr.columns ?? 80) &&
    height + 12 <= (stderr.rows ?? 24)
  );
};

/** A loading screen in progress; stop() puts the terminal back. */
export interface SetupLoading {
  stop: () => void;
}

/**
 * Show the setup screen with a spinner while setup looks something up, so the
 * person sees Glassray straight away instead of a bare terminal line. Falls back
 * to the inline spinner where the full screen does not fit.
 */
export function setupLoading(title: string, text: string): SetupLoading {
  const { stderr } = process;
  const footer = "ctrl+c cancel";
  const width = Math.max(17 + title.length, text.length + 2, footer.length);
  if (!fullScreen(width, 1)) {
    const inline = spinner(text);
    return { stop: () => inline.stop() };
  }
  let frame = 0;
  /** Redraw with the current spinner frame. */
  const draw = (): void =>
    drawFrame(
      title,
      [],
      [`${paintErr(LOADING_FRAMES[frame]!, PALETTE.acid)} ${dim(text, MODE_ERR)}`],
      footer,
      width,
    );
  const timer = setInterval(() => {
    frame = (frame + 1) % LOADING_FRAMES.length;
    draw();
  }, 90);
  let stopped = false;
  /** Leave the alternate screen and stop listening; safe to call twice. */
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    stderr.off("resize", draw);
    process.off("exit", stop);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    process.off("SIGHUP", hangup);
    stderr.write("\x1b[?25h\x1b[?1049l");
  };
  /** Restore the terminal, then exit with the code the menu uses for the same signal. */
  const quit = (text: string, code: number): void => {
    stop();
    stderr.write(text + "\n");
    process.exit(code);
  };
  /** Ctrl+C while loading. */
  const interrupt = (): void => quit("Setup cancelled.", 130);
  /** Stopped (SIGTERM): Node's default exit would skip the exit listener and leave the cursor hidden. */
  const terminate = (): void => quit("Setup stopped.", 143);
  /** The terminal closed (SIGHUP). */
  const hangup = (): void => quit("Terminal closed.", 129);
  process.once("exit", stop);
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  process.once("SIGHUP", hangup);
  stderr.on("resize", draw);
  stderr.write("\x1b[?1049h\x1b[?25l");
  draw();
  return { stop };
}

interface Menu {
  title: string;
  lines?: string[];
  choices: string[];
  initial?: number;
  shortcuts?: Record<string, string>;
}

/** A selection is an index into choices, or a key from shortcuts. */
export async function setupMenu(menu: Menu): Promise<number | string> {
  const { stdin, stderr } = process;
  const lines = menu.lines ?? [];
  const shortcuts = Object.entries(menu.shortcuts ?? {});
  const initial = menu.initial ?? 0;
  const footer = [
    ...(menu.choices.length > 1 ? ["↑↓ move"] : []),
    "enter select",
    ...shortcuts.map(([key, label]) => `${key} ${label}`),
  ].join("   ");
  // Let the terminal wrap and scroll naturally for long lists and small screens.
  const contents = [" ".repeat(17) + menu.title, ...lines, ...menu.choices, footer];
  const contentWidth = contents.reduce((max, line) => Math.max(max, [...line].length), 0);
  if (!fullScreen(contentWidth, lines.length + menu.choices.length)) {
    stderr.write(`\n  ${menu.title}\n`);
    for (const line of lines) stderr.write(`  ${line}\n`);
    const index = await pick(
      "Choose an option",
      [...menu.choices, ...shortcuts.map(([, label]) => label)],
      initial,
    );
    return index < menu.choices.length ? index : shortcuts[index - menu.choices.length]![0];
  }

  let selected = initial;
  const draw = (): void => {
    const body = menu.choices.map((choice, i) =>
      i === selected ? paintErr(`▸ ${choice}`, PALETTE.acid) : `  ${choice}`,
    );
    drawFrame(menu.title, lines, body, footer, contentWidth);
  };

  const wasRaw = stdin.isRaw;
  const wasFlowing = stdin.readableFlowing === true;
  emitKeypressEvents(stdin);
  return new Promise((resolve, reject) => {
    const restore = (): void => {
      stdin.off("keypress", onKey);
      stdin.off("end", cancel);
      stderr.off("resize", draw);
      process.off("exit", restore);
      process.off("SIGTERM", terminate);
      process.off("SIGHUP", hangup);
      stdin.setRawMode(wasRaw);
      if (!wasFlowing) stdin.pause();
      stderr.write("\x1b[?25h\x1b[?1049l");
    };
    const cancel = (): void => {
      restore();
      reject(new CliError("Setup cancelled.", 130));
    };
    const terminate = (): void => {
      restore();
      reject(new CliError("Setup stopped.", 143));
    };
    const hangup = (): void => {
      restore();
      reject(new CliError("Terminal closed.", 129));
    };
    const onKey = (_text: string, key: Key): void => {
      const name = key.name ?? "";
      if (key.ctrl && (name === "c" || name === "d")) return cancel();
      if (name === "up" || name === "down") {
        selected =
          (selected + (name === "up" ? -1 : 1) + menu.choices.length) % menu.choices.length;
        draw();
        return;
      }
      const shortcut = name === "escape" ? "esc" : name;
      if (!shortcuts.some(([k]) => k === shortcut) && name !== "return") {
        if (name === "escape") cancel();
        return;
      }
      restore();
      resolve(name === "return" ? selected : shortcut);
    };
    process.once("exit", restore);
    process.once("SIGTERM", terminate);
    process.once("SIGHUP", hangup);
    stdin.setRawMode(true);
    stdin.on("keypress", onKey);
    stdin.once("end", cancel);
    stderr.on("resize", draw);
    stderr.write("\x1b[?1049h\x1b[?25l");
    draw();
    stdin.resume();
  });
}
