/** pi's state for another machine: its base agent directory, and the copy of a pane's generated one
 * that reads it there. */
import { cp, lstat, readFile, readdir, readlink, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { Effect } from "effect";

import {
  PROVIDER_CREDENTIALS,
  type AwayEntry,
  type AwayState,
  type GeneratedAway,
} from "@corvi/agents/harnesses";
import { attempt, localMcpServers, relocateFoundSessions } from "@corvi/agents/node";
import { isWithin } from "@corvi/agents/paths";
import { asRecord, type TranscriptError } from "@corvi/agents/transcripts";

import { piSessionDirectoryName } from "../transcriptFormat.ts";
import { piSessionRoots, piSessionsUnder } from "./transcripts.ts";

/** Logins pi renews as it runs. */
const LOGINS = ["auth.json", "mcp-auth.json"];

/** What else of the base agent directory goes as it is. */
const CARRIED = [
  "models.json",
  "models-store.json",
  "keybindings.json",
  "SYSTEM.md",
  "APPEND_SYSTEM.md",
  "AGENTS.override.md",
  "extensions",
  "skills",
  "prompts",
  "themes",
];

/** Built for the machine they are on: pi installs its packages again where they are missing. */
const MADE = ["npm", "bin", "sessions"];

/** Where the skills every agent shares (`~/.agents/skills`) are in the carried state. */
const SHARED_SKILLS = "agents-skills";

/** Which directories pi was told to trust, or not to, of the change alone and as they are there. */
const trustThere: NonNullable<AwayEntry["rewrite"]> = (text, { from, to }) => {
  const directories = [...from].sort((a, b) => b.length - a.length);
  let trust: Record<string, unknown> = {};
  try {
    trust = asRecord(JSON.parse(text)) ?? {};
  } catch {
    // pi asks there, as it would with none.
  }
  const moved = Object.entries(trust).flatMap(([path, answer]) => {
    const base = directories.find((one) => isWithin(one, path));
    return base === undefined ? [] : [[to + path.slice(base.length), answer] as const];
  });
  return `${JSON.stringify(Object.fromEntries(moved), null, 2)}\n`;
};

type Places = {
  readonly home: string;
  readonly agentDir: string;
  readonly sharedSkills: string;
  /** Whether there are shared skills to carry. */
  readonly hasSharedSkills: boolean;
};

/** A path of this machine as it is on the other, or undefined when it does not go. */
const pathThere = (path: string, places: Places, input: GeneratedAway): string | undefined => {
  if (isWithin(places.agentDir, path)) {
    const rel = relative(places.agentDir, path);
    const [top = ""] = rel.split("/");
    return [...LOGINS, ...CARRIED, ...MADE, "trust.json"].includes(top) ? join(input.state, rel) : undefined;
  }
  if (isWithin(places.sharedSkills, path))
    return join(input.state, SHARED_SKILLS, relative(places.sharedSkills, path));
  return input.delivered(path);
};

/** The generated `settings.json` for the other machine: every path as it is there, and what is at
 * a path that does not go left out and named. */
const settingsThere = (
  settings: Readonly<Record<string, unknown>>,
  places: Places,
  input: GeneratedAway,
): { readonly settings: Record<string, unknown>; readonly left: readonly string[] } => {
  const left: string[] = [];
  /** A resource entry: a path, with pi's one-letter prefix or none, or a name that is no path. */
  const entryThere = (entry: string): string | undefined => {
    const prefix = /^[-+!]/.test(entry) ? entry.slice(0, 1) : "";
    const path = entry.slice(prefix.length);
    if (!path.startsWith("/")) return entry;
    const there = pathThere(path, places, input);
    // Leaving out what is not there anyway loses nothing.
    if (there === undefined && prefix !== "-" && prefix !== "!") left.push(path);
    return there === undefined ? undefined : `${prefix}${there}`;
  };
  const moved = (value: unknown): unknown =>
    !Array.isArray(value)
      ? value
      : value.flatMap((entry: unknown) => {
          if (typeof entry === "string") {
            const there = entryThere(entry);
            return there === undefined ? [] : [there];
          }
          const source = (entry as { source?: unknown } | null)?.source;
          if (typeof source !== "string") return [entry];
          const there = entryThere(source);
          return there === undefined ? [] : [{ ...(entry as object), source: there }];
        });
  // Where this machine keeps its sessions says nothing about that one.
  const { sessionDir: _here, ...rest } = settings;
  const result: Record<string, unknown> = { ...rest };
  for (const key of ["extensions", "skills", "packages", "prompts", "themes"])
    if (result[key] !== undefined) result[key] = moved(result[key]);
  // pi finds the shared skills from the home directory here; there they are named, unless the
  // profile turns them off.
  const skills = Array.isArray(settings.skills) ? (settings.skills as unknown[]) : [];
  if (places.hasSharedSkills && !skills.includes(`!${places.sharedSkills}/*`))
    // Before the profile's own entries: one that leaves a skill out comes after what it is in.
    result.skills = [
      join(input.state, SHARED_SKILLS),
      ...(Array.isArray(result.skills) ? (result.skills as unknown[]) : []),
    ];
  return { settings: result, left };
};

/** Make the copy of a generated agent directory that a pane on the other machine gets: its links
 * lead to the carried state, and its settings name that machine's paths. */
const generatedThere = (
  places: Places,
  input: GeneratedAway,
): Effect.Effect<readonly string[], TranscriptError> =>
  attempt("could not make pi's agent directory for the worker", async () => {
    const left: string[] = [];
    for (const name of await readdir(input.from)) {
      const from = join(input.from, name);
      const to = join(input.to, name);
      const found = await lstat(from);
      if (found.isSymbolicLink()) {
        const target = pathThere(resolve(dirname(from), await readlink(from)), places, input);
        if (target !== undefined) await symlink(target, to);
      } else if (name === "settings.json") {
        const there = settingsThere(
          JSON.parse(await readFile(from, "utf8")) as Record<string, unknown>,
          places,
          input,
        );
        left.push(...there.left);
        await writeFile(to, `${JSON.stringify(there.settings, null, 2)}\n`);
      } else {
        if (name === "mcp.json") {
          const mcp = asRecord(JSON.parse(await readFile(from, "utf8")));
          left.push(...localMcpServers(mcp?.mcpServers, places.home));
        }
        await cp(from, to, { recursive: true });
      }
    }
    return left;
  });

const byDirectory =
  (root: string) =>
  (cwd: string): string =>
    join(root, piSessionDirectoryName(cwd));

const move = (
  roots: readonly string[],
  from: readonly string[],
  to: string,
  folderOf: (cwd: string) => string,
): Effect.Effect<number, TranscriptError> =>
  Effect.flatMap(piSessionsUnder(roots, from), (found) =>
    relocateFoundSessions({ found, from, to, folderOf, extension: ".jsonl" }),
  );

export const piStateAway = (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  locations: { readonly agentDir: string; readonly sharedSkills: string },
): Effect.Effect<AwayState> =>
  Effect.gen(function* () {
    const { agentDir, sharedSkills } = locations;
    const roots = yield* piSessionRoots(env, home);
    const grouped = join(agentDir, "sessions");
    const root = roots[0] ?? grouped;
    const places: Places = {
      home,
      agentDir,
      sharedSkills,
      hasSharedSkills: yield* Effect.promise(() =>
        stat(sharedSkills).then(
          () => true,
          () => false,
        ),
      ),
    };
    return {
      carried: [
        ...LOGINS.map((name): AwayEntry => ({ from: join(agentDir, name), as: name, follows: true })),
        ...CARRIED.map((name): AwayEntry => ({ from: join(agentDir, name), as: name })),
        { from: join(agentDir, "trust.json"), as: "trust.json", rewrite: trustThere },
        { from: sharedSkills, as: SHARED_SKILLS },
      ],
      made: MADE,
      // The pane's own generated directory is what it names, and that leads here.
      variables: () => ({}),
      // Where that machine's user keeps their own sessions.
      unset: ["PI_CODING_AGENT_SESSION_DIR"],
      generatedEnvironment: (input) => generatedThere(places, input),
      credentials: [...PROVIDER_CREDENTIALS, "OPENCODE_API_KEY"],
      sessions: {
        kind: "files",
        root,
        as: "sessions",
        // From every place this machine's configuration has kept them, not only today's.
        go: ({ from, to }) => move(roots, from.directories, to.directory, byDirectory(to.root)),
        // A directory the user chose holds the files themselves, not a folder per directory.
        back: ({ from, to }) =>
          move(
            [from.root],
            from.directories,
            to.directory,
            root === grouped ? byDirectory(to.root) : () => to.root,
          ),
      },
      notCarried: [],
    };
  });
