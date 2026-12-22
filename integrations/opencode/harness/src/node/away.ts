/** opencode's state for another machine. Its login and every session it ever had are one database,
 * so the program itself is asked for what goes, on both machines: two versions of opencode never
 * open one file. Checked against opencode 2.6.6: `auth import` and `session import` leave alone
 * what is already there, an import needs its directory and the session's parent to be there, and
 * deleting a session deletes its children. */
import { join } from "node:path";
import { Effect } from "effect";

import type { AskedProgram, AskedState, AwayState } from "@corvi/agents/harnesses";
import { withDirectoryInJson } from "@corvi/agents/node";
import { isWithin } from "@corvi/agents/paths";
import { TranscriptError, asRecord, asString } from "@corvi/agents/transcripts";

import { OPENCODE_PANE_FLAGS } from "../launch.ts";

const parsed = (what: string, text: string): Effect.Effect<unknown, TranscriptError> =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    // Not the text: it may be a login.
    catch: () => new TranscriptError({ message: `opencode's ${what} is not JSON` }),
  });

type Credential = Readonly<Record<string, unknown>> & { readonly id: string };

const credentialsOf = (value: unknown): readonly Credential[] =>
  (Array.isArray(value) ? value : [])
    .flatMap((item: unknown) => {
      const record = asRecord(item);
      const id = asString(record?.id);
      return record === undefined || id === undefined ? [] : [{ ...record, id }];
    })
    .sort((a, b) => a.id.localeCompare(b.id));

const readCredentials = (program: AskedProgram): Effect.Effect<readonly Credential[], TranscriptError> =>
  program.run(["auth", "export", ...OPENCODE_PANE_FLAGS]).pipe(
    Effect.flatMap((text) => parsed("login", text)),
    Effect.map(credentialsOf),
  );

const importCredentials = (
  program: AskedProgram,
  credentials: readonly Credential[],
): Effect.Effect<void, TranscriptError> =>
  credentials.length === 0
    ? Effect.void
    : Effect.asVoid(
        program.run(["auth", "import", ...OPENCODE_PANE_FLAGS], { stdin: JSON.stringify(credentials) }),
      );

const writeLogin = (program: AskedProgram, login: string): Effect.Effect<void, TranscriptError> =>
  Effect.gen(function* () {
    const wanted = credentialsOf(yield* parsed("login", login));
    const present = yield* readCredentials(program);
    const same = (one: Credential, among: readonly Credential[]): boolean =>
      among.some((other) => JSON.stringify(other) === JSON.stringify(one));
    // One that is there is left alone by an import, so what differs is taken out first.
    const replaced = present.filter((one) => !same(one, wanted));
    const restore = importCredentials(program, replaced).pipe(Effect.ignore);
    yield* Effect.gen(function* () {
      for (const { id } of replaced)
        yield* program.run([
          "api",
          ...OPENCODE_PANE_FLAGS,
          "DELETE",
          `/api/credential/${encodeURIComponent(id)}`,
        ]);
      yield* importCredentials(
        program,
        wanted.filter((one) => !same(one, present)),
      );
    }).pipe(Effect.onError(() => restore));
  });

type Listed = { readonly id: string; readonly parent?: string; readonly directory: string };

/** Every session the program has, its own subagents' included, which `session list` leaves out. */
const listSessions = (program: AskedProgram): Effect.Effect<readonly Listed[], TranscriptError> =>
  program.run(["api", ...OPENCODE_PANE_FLAGS, "GET", "/api/session?limit=100000"]).pipe(
    Effect.flatMap((text) => parsed("list of sessions", text)),
    Effect.map((answer) => {
      const data = asRecord(answer)?.data;
      return (Array.isArray(data) ? data : []).flatMap((item: unknown): Listed[] => {
        const record = asRecord(item);
        const id = asString(record?.id);
        const directory = asString(asRecord(record?.location)?.directory);
        const parent = asString(record?.parentID);
        if (id === undefined || directory === undefined) return [];
        return [{ id, directory, ...(parent === undefined ? {} : { parent }) }];
      });
    }),
  );

/** A session and what descends from it, parents first. */
const familyOf = (root: Listed, all: readonly Listed[]): readonly Listed[] => [
  root,
  ...all.filter((one) => one.parent === root.id).flatMap((child) => familyOf(child, all)),
];

const exportSession = (program: AskedProgram, id: string): Effect.Effect<string, TranscriptError> =>
  program.run(["session", "export", id, ...OPENCODE_PANE_FLAGS]);

type Exported = { readonly id: string; readonly directory: string; readonly text: string };

/** What exports say, without what an import writes anew, in one order. */
const said = (sessions: readonly Exported[]): Effect.Effect<string, TranscriptError> =>
  Effect.map(
    Effect.forEach(sessions, ({ text }) =>
      Effect.map(parsed("session", text), (value) => {
        const record = asRecord(value) ?? {};
        const { time: _time, projectID: _project, ...info } = asRecord(record.info) ?? {};
        const fields = Object.entries(info).sort(([a], [b]) => a.localeCompare(b));
        return JSON.stringify({ ...record, info: Object.fromEntries(fields) });
      }),
    ),
    (all) => JSON.stringify([...all].sort()),
  );

/** An export of a session as the child of `parent`, or of none. */
const under = (text: string, parent: string | undefined): Effect.Effect<string, TranscriptError> =>
  Effect.map(parsed("session", text), (value) => {
    const record = asRecord(value) ?? {};
    const { parentID: _was, ...info } = asRecord(record.info) ?? {};
    return JSON.stringify({ ...record, info: parent === undefined ? info : { ...info, parentID: parent } });
  });

const importSessions = (
  program: AskedProgram,
  sessions: readonly Exported[],
): Effect.Effect<void, TranscriptError> =>
  Effect.gen(function* () {
    for (const { directory, text } of sessions) {
      yield* program.makeDirectory(directory);
      yield* program.withFile(text, (path) =>
        program.run(["session", "import", path, "--directory", directory, ...OPENCODE_PANE_FLAGS]),
      );
    }
  });

const copySessions: AskedState["copySessions"] = ({ from, to }) =>
  Effect.gen(function* () {
    const directories = [...from.directories].sort((a, b) => b.length - a.length);
    const baseOf = (cwd: string): string | undefined => directories.find((one) => isWithin(one, cwd));
    const ours = (yield* listSessions(from.program)).filter((one) => baseOf(one.directory) !== undefined);
    if (ours.length === 0) return 0;
    const theirs = yield* listSessions(to.program);
    const ids = new Set(ours.map((one) => one.id));
    let copied = 0;
    for (const root of ours.filter((one) => one.parent === undefined || !ids.has(one.parent))) {
      const present = theirs.find((one) => one.id === root.id);
      const sessions: Exported[] = [];
      for (const one of familyOf(root, ours)) {
        const text = directories.reduce(
          (result, directory) => withDirectoryInJson(result, directory, to.directory),
          yield* exportSession(from.program, one.id),
        );
        const directory = to.directory + one.directory.slice(baseOf(one.directory)!.length);
        // A parent that ran outside the change does not go: the session is one of its own there,
        // and its parent's again where that is.
        const kept = one === root && root.parent !== present?.parent;
        sessions.push({ id: one.id, directory, text: kept ? yield* under(text, present?.parent) : text });
      }
      const before: Exported[] = [];
      if (present !== undefined)
        for (const one of familyOf(present, theirs))
          before.push({
            id: one.id,
            directory: one.directory,
            text: yield* exportSession(to.program, one.id),
          });
      // Deleting a session deletes its children, and one that ran outside the change did not go:
      // it is put back as it was.
      const wanted = [...sessions, ...before.filter(({ id }) => !sessions.some((one) => one.id === id))];
      if ((yield* said(before)) === (yield* said(wanted))) continue;
      const remove = to.program.run(["session", "delete", root.id, ...OPENCODE_PANE_FLAGS]);
      if (present !== undefined) yield* remove;
      yield* importSessions(to.program, wanted).pipe(
        // The conversation as it was, in place of half of the new one.
        Effect.onError(() =>
          before.length === 0
            ? Effect.void
            : Effect.andThen(Effect.ignore(remove), Effect.ignore(importSessions(to.program, before))),
        ),
      );
      copied += sessions.length;
    }
    return copied;
  });

const asked: AskedState = {
  readLogin: (program) =>
    Effect.map(readCredentials(program), (credentials) =>
      credentials.length === 0 ? undefined : JSON.stringify(credentials),
    ),
  writeLogin,
  // A key stays what it is; only what a provider granted is renewed.
  renews: (login) => credentialsOf(JSON.parse(login)).some((one) => asRecord(one.value)?.type === "oauth"),
  copySessions,
};

export const opencodeStateAway = (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): AwayState => ({
  carried: [
    {
      from: env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode"),
      as: "config",
      // What opencode installs again there, and its background service on this machine.
      except: ["node_modules", "service.json", join("plugin", "corvi.ts")],
    },
  ],
  // Read by opencode alone, where XDG's would move every program of the pane.
  variables: (dir) => ({
    OPENCODE_CONFIG_DIR: join(dir, "config"),
    OPENCODE_DB: join(dir, "opencode.db"),
  }),
  extension: { as: "config/plugin/corvi.ts", source: "integrations/opencode/src/index.ts" },
  sessions: "stay",
  asked,
  notCarried: [],
});
