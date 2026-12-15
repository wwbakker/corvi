/** The transcripts over several harnesses' stores: each asked in turn, their sessions together
 * newest first, and one that cannot be read leaving the others'. Each harness's own store is
 * tested in its package (`integrations/<harness>/harness/test/transcripts.test.ts`). */
import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { captureErrors } from "@corvi/test-support/console";
import { testTempDir } from "@corvi/test-support/temp";
import type { HarnessSessionDto } from "@corvi/contracts/transcripts";
import { AbsolutePath } from "@corvi/contracts/paths";
import type { TranscriptCopies, TranscriptStore } from "../src/harnesses/index.ts";
import { transcriptsLayer } from "../src/node/transcripts.ts";
import { AgentTranscripts, TranscriptError } from "../src/transcripts.ts";

const copies: TranscriptCopies = {
  extension: ".json",
  parse: () => {
    throw new Error("no copy is read here");
  },
};

/** A store whose sessions are `found`, each kept when the change's own; or one that fails. */
const storeOf = (found: readonly HarnessSessionDto[] | string): TranscriptStore => ({
  collect: () => Effect.succeed({ copied: 0, notes: [] }),
  sessions: ({ whereOf }) =>
    typeof found === "string"
      ? Effect.fail(new TranscriptError({ message: found }))
      : Effect.succeed(found.filter((one) => whereOf(one.cwd) !== undefined)),
});

const session = (harness: string, sessionId: string, cwd: string, day: number): HarnessSessionDto => ({
  harness,
  sessionId,
  cwd,
  where: "",
  title: sessionId,
  updatedAt: new Date(Date.UTC(2026, 10, day)).toISOString(),
});

const sessionsIn = (
  change: string,
  stores: readonly { harness: string; store: TranscriptStore }[],
): Promise<readonly HarnessSessionDto[]> =>
  Effect.runPromise(
    Effect.flatMap(AgentTranscripts, (transcripts) =>
      transcripts.sessions({ from: AbsolutePath.make(change), exclude: [] }),
    ).pipe(Effect.provide(transcriptsLayer(stores.map((one) => ({ ...one, copies }))))),
  );

test("every harness's sessions together, newest first", async () => {
  const root = await testTempDir("transcripts-layer");
  try {
    const change = join(root, "fix");
    await mkdir(change, { recursive: true });
    const listed = await sessionsIn(change, [
      {
        harness: "a",
        store: storeOf([session("a", "a-old", change, 3), session("a", "elsewhere", "/x", 9)]),
      },
      { harness: "b", store: storeOf([session("b", "b-new", change, 5)]) },
    ]);
    expect(listed.map((one) => one.sessionId)).toEqual(["b-new", "a-old"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a harness whose store cannot be read leaves the other harnesses' sessions", async () => {
  using errors = captureErrors();
  const root = await testTempDir("transcripts-layer");
  try {
    const change = join(root, "fix");
    await mkdir(change, { recursive: true });
    const listed = await sessionsIn(change, [
      { harness: "a", store: storeOf([session("a", "own", change, 3)]) },
      { harness: "b", store: storeOf("b broke") },
    ]);
    expect(listed.map((one) => [one.harness, one.sessionId])).toEqual([["a", "own"]]);
    expect(errors.lines).toEqual(["b sessions: b broke"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a copy is listed and read by its harness's copies where that harness keeps no store", async () => {
  const root = await testTempDir("transcripts-layer");
  try {
    const dir = join(root, "transcripts");
    await mkdir(join(dir, "kept"), { recursive: true });
    await writeFile(join(dir, "kept", "s1.json"), JSON.stringify({ title: "Kept" }));
    // The harness is no longer used here: it has copies to read, and no store.
    const keptCopies: TranscriptCopies = {
      extension: ".json",
      parse: (text, meta) => ({
        summary: {
          ...meta,
          harness: "kept",
          sessionId: "s1",
          cwd: "/c",
          title: (JSON.parse(text) as { title: string }).title,
          entries: 0,
        },
        entries: [],
      }),
    };
    const [listed, one] = await Effect.runPromise(
      Effect.gen(function* () {
        const transcripts = yield* AgentTranscripts;
        return [
          yield* transcripts.list(AbsolutePath.make(dir)),
          yield* transcripts.read(AbsolutePath.make(dir), "kept/s1.json"),
        ] as const;
      }).pipe(Effect.provide(transcriptsLayer([{ harness: "kept", copies: keptCopies }]))),
    );
    expect(listed.map((summary) => [summary.id, summary.title])).toEqual([["kept/s1.json", "Kept"]]);
    expect(one.summary.harness).toBe("kept");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
