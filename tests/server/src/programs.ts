/** Stand-ins for the programs the server calls. */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Put a shell script called `name` in the folder that is first on the server's PATH. */
export const standIn = async (root: string, name: string, script: string): Promise<void> => {
  const folder = join(root, "bin");
  await mkdir(folder, { recursive: true });
  const path = join(folder, name);
  // Renamed into place: a server that runs may start it at any moment.
  await writeFile(`${path}.new`, `#!/bin/sh\n${script}\n`);
  await chmod(`${path}.new`, 0o755);
  await rename(`${path}.new`, path);
};

export type Said = { readonly out?: string | object; readonly err?: string; readonly code?: number };

export type Scripted = {
  /** What a call answers whose arguments, joined by spaces, begin with `start`; the longest one counts. */
  readonly answers: (start: string, said: Said) => Promise<void>;
  /** The arguments of every call so far, one line each. */
  readonly calls: () => Promise<readonly string[]>;
};

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** A program that answers what a test says and keeps what it was asked. One it knows no answer to fails, and
 * says so. */
export const scripted = (root: () => string, name: string): Scripted => {
  const answers = new Map<string, Said>();
  const log = (): string => join(root(), `${name}.calls`);
  return {
    answers: async (start, said) => {
      answers.set(start, said);
      const cases = [...answers]
        .sort(([a], [b]) => b.length - a.length)
        .map(([begins, { out = "", err = "", code = 0 }]) => {
          const text = typeof out === "string" ? out : JSON.stringify(out);
          return `${quoted(begins)}*) printf %s ${quoted(text)}; printf %s ${quoted(err)} >&2; exit ${code};;`;
        });
      await standIn(
        root(),
        name,
        [
          `line=$(printf '%s ' "$@" | tr '\\n' ' ')`,
          `printf '%s\\n' "$line" >> ${quoted(log())}`,
          `case "$line" in`,
          ...cases,
          `esac`,
          `echo "the test gave no answer to: $line" >&2; exit 1`,
        ].join("\n"),
      );
    },
    calls: async () =>
      (await readFile(log(), "utf8").catch(() => ""))
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
  };
};
