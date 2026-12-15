/** opencode's sessions, read through its own CLI: how an export and the session list read, and
 * what its store copies and offers to resume. */
import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, type Layer } from "effect";

import { testTempDir } from "@corvi/test-support/temp";
import { AbsolutePath } from "@corvi/contracts/paths";
import { AgentTranscripts } from "@corvi/agents/transcripts";
import { transcriptsLayer } from "@corvi/agents/node";
import { parseOpencodeExport, parseOpencodeSessionList } from "../src/transcriptFormat.ts";
import {
  opencodeTranscriptCopies,
  opencodeTranscriptStore,
  type OpencodeCli,
} from "../src/node/transcripts.ts";

/** The transcripts over opencode's store through `cli`, as on a machine with only opencode. */
const opencodeLayer = (cli: OpencodeCli): Layer.Layer<AgentTranscripts> =>
  transcriptsLayer([
    { harness: "opencode", copies: opencodeTranscriptCopies, store: opencodeTranscriptStore(cli) },
  ]);

const inTemp = async (body: (root: string) => Promise<void>): Promise<void> => {
  const root = await testTempDir("opencode-transcripts");
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("an opencode export reads as a conversation", () => {
  const exported = JSON.stringify({
    info: {
      id: "ses_1",
      title: "Greeting",
      time: { created: 1790633002024 },
      location: { directory: "/changes/x" },
    },
    messages: [
      { id: "m1", time: { created: 1790633002495 }, text: "hi", type: "user" },
      {
        id: "m2",
        time: { created: 1790633002514 },
        type: "assistant",
        content: [{ type: "text", text: "Hello!" }],
      },
    ],
  });
  const transcript = parseOpencodeExport(exported, { id: "opencode/ses_1.json", where: "" });
  expect(transcript.summary).toMatchObject({
    harness: "opencode",
    sessionId: "ses_1",
    cwd: "/changes/x",
    title: "Greeting",
  });
  expect(transcript.entries).toMatchObject([
    { _tag: "Message", role: "user", text: "hi" },
    { _tag: "Message", role: "assistant", text: "Hello!" },
  ]);
});

test("opencode's session list is read leniently: ids, directories, titles and update times", () => {
  expect(
    parseOpencodeSessionList(
      JSON.stringify([
        // An item as opencode 2.4.5 writes it.
        {
          id: "ses_da286ba66ffePXVNsaJv2PAJU3",
          title: "Fix it",
          updated: Date.UTC(2026, 10, 1),
          created: Date.UTC(2026, 9, 31),
          projectId: "9958d2a4ae163616a60081722b248afd71497871",
          directory: "/c/x",
        },
        { id: "ses_b" },
        { title: "no id" },
      ]),
    ),
  ).toEqual([
    {
      id: "ses_da286ba66ffePXVNsaJv2PAJU3",
      directory: "/c/x",
      title: "Fix it",
      updatedAt: "2026-11-01T00:00:00.000Z",
    },
    { id: "ses_b" },
  ]);
  expect(parseOpencodeSessionList("not json")).toEqual([]);
  // Times compare as text: an offset is turned into UTC, and what is not a time is left out.
  expect(
    parseOpencodeSessionList(
      JSON.stringify([
        { id: "ses_tz", updated: "2026-11-01T02:00:00+02:00" },
        { id: "ses_bad", updated: "yesterday" },
        { id: "ses_far", updated: 1e20 },
      ]),
    ),
  ).toEqual([{ id: "ses_tz", updatedAt: "2026-11-01T00:00:00.000Z" }, { id: "ses_bad" }, { id: "ses_far" }]);
});

test("collecting copies the sessions opencode lists in the change that ran there", () =>
  inTemp(async (root) => {
    const change = join(root, "changes", "fix");
    // A change with nothing in it reads as gone, with nobody to ask: this one has its checkout.
    await mkdir(join(change, "corvi"), { recursive: true });
    const opencode: OpencodeCli = {
      listSessions: (cwd) =>
        Effect.succeed(cwd === change ? JSON.stringify([{ id: "ses_a" }, { id: "ses_elsewhere" }]) : "[]"),
      exportSession: (id) =>
        Effect.succeed(
          JSON.stringify({
            info: { id, location: { directory: id === "ses_a" ? change : "/somewhere/else" } },
            messages: [{ type: "user", text: "hello" }],
          }),
        ),
    };
    const to = join(change, "transcripts");
    const { collected, listed } = await Effect.runPromise(
      Effect.gen(function* () {
        const transcripts = yield* AgentTranscripts;
        const collected = yield* transcripts.collect({
          from: AbsolutePath.make(change),
          to: AbsolutePath.make(to),
        });
        return { collected, listed: yield* transcripts.list(AbsolutePath.make(to)) };
      }).pipe(Effect.provide(opencodeLayer(opencode))),
    );
    // Its export says where it ran: the one that ran elsewhere is not the change's.
    expect(collected).toEqual({ copied: 1, notes: [] });
    expect(listed.map((summary) => [summary.id, summary.where])).toEqual([["opencode/ses_a.json", ""]]);
  }));

test("the sessions to resume are asked in the change and its checkouts, never where they are left out", () =>
  inTemp(async (root) => {
    const change = join(root, "changes", "fix");
    await mkdir(join(change, "corvi"), { recursive: true });
    await mkdir(join(change, "subagents"), { recursive: true });
    const asked: string[] = [];
    const opencode: OpencodeCli = {
      listSessions: (cwd) => {
        asked.push(cwd);
        return Effect.succeed(
          cwd === change
            ? JSON.stringify([
                { id: "ses_a", title: "opencode work", directory: change, updated: Date.UTC(2026, 10, 4) },
                { id: "ses_far", directory: "/somewhere/else", updated: Date.UTC(2026, 10, 9) },
              ])
            : "[]",
        );
      },
      exportSession: () => Effect.die(new Error("listing sessions does not export them")),
    };
    const listed = await Effect.runPromise(
      Effect.flatMap(AgentTranscripts, (transcripts) =>
        transcripts.sessions({
          from: AbsolutePath.make(change),
          exclude: [AbsolutePath.make(join(change, "subagents"))],
        }),
      ).pipe(Effect.provide(opencodeLayer(opencode))),
    );
    expect(listed).toEqual([
      {
        harness: "opencode",
        sessionId: "ses_a",
        cwd: change,
        where: "",
        title: "opencode work",
        updatedAt: "2026-11-04T00:00:00.000Z",
      },
    ]);
    expect(asked.sort()).toEqual([change, join(change, "corvi")].sort());
  }));

test("a harness's copies still read where it keeps no store", () =>
  inTemp(async (root) => {
    const dir = join(root, "transcripts");
    await mkdir(join(dir, "opencode"), { recursive: true });
    await writeFile(
      join(dir, "opencode", "ses_a.json"),
      JSON.stringify({ info: { id: "ses_a", title: "Kept", directory: "/c" }, messages: [] }),
    );
    // opencode is not used on this machine: it has no store, and its copy is listed and read.
    const layer = transcriptsLayer([{ harness: "opencode", copies: opencodeTranscriptCopies }]);
    const [listed, one] = await Effect.runPromise(
      Effect.gen(function* () {
        const transcripts = yield* AgentTranscripts;
        return [
          yield* transcripts.list(AbsolutePath.make(dir)),
          yield* transcripts.read(AbsolutePath.make(dir), "opencode/ses_a.json"),
        ] as const;
      }).pipe(Effect.provide(layer)),
    );
    expect(listed.map((summary) => summary.id)).toEqual(["opencode/ses_a.json"]);
    expect(one.summary.harness).toBe("opencode");
  }));
