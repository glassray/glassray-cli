import { emitKeypressEvents, type Key } from "node:readline";
import { CliError } from "./errors.js";
import { pick } from "./prompt.js";
import { bold, dim, MODE_ERR, paintErr, PALETTE, renderMark } from "./ui.js";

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
  const width = stderr.columns ?? 80;
  // Let the terminal wrap and scroll naturally for long lists and small screens.
  const contents = [" ".repeat(17) + menu.title, ...lines, ...menu.choices, footer];
  const contentWidth = contents.reduce((max, line) => Math.max(max, [...line].length), 0);
  if (
    !stderr.isTTY ||
    process.env.TERM === "dumb" ||
    !stdin.setRawMode ||
    contentWidth + 6 > width ||
    lines.length + menu.choices.length + 12 > (stderr.rows ?? 24)
  ) {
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
    const pad = " ".repeat(
      Math.max(2, Math.floor(((stderr.columns ?? width) - Math.max(58, contentWidth)) / 2)),
    );
    const block = renderMark(MODE_ERR).map(
      (line, i) => pad + line + (i === 2 ? "  " + bold(menu.title, MODE_ERR) : ""),
    );
    block.push(...lines.map((line) => pad + dim(line, MODE_ERR)), "");
    for (const [i, choice] of menu.choices.entries()) {
      block.push(pad + (i === selected ? paintErr(`▸ ${choice}`, PALETTE.acid) : `  ${choice}`));
    }
    const rows = stderr.rows ?? 24;
    const header = "  $ glassray setup";
    const top = Math.max(0, Math.floor((rows - block.length - 3) / 2));
    const bottom = Math.max(0, rows - top - block.length - 3);
    stderr.write(
      "\x1b[H\x1b[2J" +
        [
          dim(header, MODE_ERR),
          ...Array<string>(top).fill(""),
          ...block,
          ...Array<string>(bottom).fill(""),
          "  " + dim(footer, MODE_ERR),
        ].join("\n"),
    );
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
