/** Stand-in agents: a script in the place of `claude` or `pi` that writes down what it was given. */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { budget, waitFor } from "@corvi/test-support/wait";
import type { Answer, Api } from "./api.ts";
import { standIn } from "./programs.ts";

const folderOf = (root: string): string => join(root, "agents");

/** Put a stand-in called `name` first on the server's PATH. For each window it runs in, it writes its
 * arguments, its environment and every line typed into it, and it runs until its window is closed or
 * `end` is typed. */
export const agentStandIn = (root: string, name: string): Promise<void> =>
  standIn(
    root,
    name,
    `folder='${folderOf(root)}'/"$CORVI_SESSION_ID"
mkdir -p "$folder"
: > "$folder/typed"
pwd > "$folder/directory"
printf '%s\\n' "$@" > "$folder/arguments"
env > "$folder/environment.part"
mv "$folder/environment.part" "$folder/environment"
while IFS= read -r line; do
  printf '%s\\n' "$line" >> "$folder/typed"
  case "$line" in *end-of-agent*) exit 0 ;; esac
done`,
  );

export type StandInAgent = {
  readonly window: string;
  readonly session: { readonly sessionId: string; readonly incarnation: number };
  readonly environment: Readonly<Record<string, string>>;
  /** The directory it started in. */
  readonly directory: string;
  /** What followed the program's name, one after the other. */
  readonly arguments: string;
  /** Everything typed into it so far. */
  readonly typed: () => Promise<string>;
  /** Say how it stands, as the agent's own plugin does. */
  readonly report: (status: "working" | "waiting", more?: object) => Promise<Answer>;
};

/** The stand-in that runs in this window, once it has started. */
export const agentIn = async (root: string, api: Api, window: string): Promise<StandInAgent> => {
  const folder = join(folderOf(root), window);
  await waitFor(
    `an agent in window ${window}`,
    () => Promise.resolve(existsSync(join(folder, "environment"))),
    budget(20_000),
  );
  const text = (name: string): Promise<string> => readFile(join(folder, name), "utf8");
  const environment = Object.fromEntries(
    (await text("environment")).split("\n").map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }),
  );
  const session = { sessionId: window, incarnation: Number(environment.CORVI_SESSION_INCARNATION) };
  return {
    window,
    session,
    environment,
    directory: (await text("directory")).trim(),
    arguments: await text("arguments"),
    typed: () => text("typed"),
    report: (status, more = {}) => api.post("/api/terminals/status", { ...session, status, ...more }),
  };
};

/** The windows a stand-in has started in so far, whose environment holds `line` (`CORVI_CHANGE_ID=X-1`). */
export const agentWindows = async (root: string, line: string): Promise<readonly string[]> => {
  const windows = await readdir(folderOf(root)).catch(() => [] as string[]);
  const environments = await Promise.all(
    windows.map((window) => readFile(join(folderOf(root), window, "environment"), "utf8").catch(() => "")),
  );
  return windows.filter((_, at) => environments[at]?.split("\n").includes(line));
};

/** Open an agent's window in a change, and wait until its stand-in runs. */
export const openAgent = async (
  root: string,
  api: Api,
  change: string,
  harnessProfile: string,
): Promise<StandInAgent> => {
  const opened = await api.post(`/api/changes/${change}/harness-window`, {
    harnessProfile,
    directory: "change",
  });
  if (opened.status !== 201) throw new Error(`no agent window: ${opened.status} ${opened.text}`);
  return agentIn(root, api, opened.body.window);
};
