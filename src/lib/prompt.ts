/**
 * Interactive prompts — the ONE place the CLI asks the user a question, so the
 * `[Y/n]` / `[y/N]` styling and the empty-answer default are consistent
 * everywhere. Callers gate on `process.stdin.isTTY` before using these (a
 * non-interactive session must never block waiting on stdin).
 */
import readline from "node:readline/promises";

/**
 * Ask a yes/no question on stderr. `defaultYes` sets both the `[Y/n]` vs
 * `[y/N]` hint AND what an empty Enter means. Defaults to `false` (`[y/N]`) so
 * a bare Enter never takes an action — the CLI's one confirmation convention.
 * Pass `true` only for a deliberately default-yes prompt. Returns the boolean.
 */
export const confirm = async (question: string, defaultYes = false): Promise<boolean> => {
  const hint = defaultYes ? "[Y/n]" : "[y/N]";
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question(`  ${question} ${hint} `)).trim().toLowerCase();
    if (answer === "") return defaultYes;
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
};

/**
 * Ask the user to pick one option from a numbered list on stderr. Prints the
 * options (`defaultIndex` marked as the empty-Enter default), then loops until
 * a valid number lands. Returns the chosen index. `defaultIndex: null` means no
 * default: an empty Enter asks again, for a choice that must be made on purpose.
 */
export const pick = async (
  question: string,
  options: string[],
  defaultIndex: number | null = 0,
): Promise<number> => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    process.stderr.write(`  ${question}\n`);
    options.forEach((opt, i) => {
      const marker = i === defaultIndex ? " (default)" : "";
      process.stderr.write(`    ${i + 1}. ${opt}${marker}\n`);
    });
    for (;;) {
      const hint = defaultIndex === null ? "" : ` [${defaultIndex + 1}]`;
      const answer = (await rl.question(`  Choice${hint}: `)).trim();
      if (answer === "") {
        if (defaultIndex !== null) return defaultIndex;
        continue;
      }
      const n = Number.parseInt(answer, 10);
      if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
      process.stderr.write(`  Type a number from 1 to ${options.length}.\n`);
    }
  } finally {
    rl.close();
  }
};

/**
 * Ask a free-text question on stderr; loops until the answer is non-empty. With
 * `defaultValue` the question shows it as `[value]` and an empty Enter returns it.
 */
export const prompt = async (question: string, defaultValue?: string): Promise<string> => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const hint = defaultValue === undefined ? "" : ` [${defaultValue}]`;
  try {
    let value = "";
    while (value === "")
      value = (await rl.question(`  ${question}${hint} `)).trim() || (defaultValue ?? "");
    return value;
  } finally {
    rl.close();
  }
};
