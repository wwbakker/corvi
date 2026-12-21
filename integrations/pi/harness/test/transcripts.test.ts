/** pi's sessions: how a session file reads, where pi keeps them, and what its store copies and
 * offers to resume from a change. */
import { expect, test } from "bun:test";
import { mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, type Layer } from "effect";

import { testTempDir } from "@corvi/test-support/temp";
import { AbsolutePath } from "@corvi/contracts/paths";
import { AgentTranscripts } from "@corvi/agents/transcripts";
import { transcriptsLayer } from "@corvi/agents/node";
import { parsePiSession, piSessionDirectoryName } from "../src/transcriptFormat.ts";
import { piSessionRoots, piTranscriptCopies, piTranscriptStore } from "../src/node/transcripts.ts";

/** The transcripts over pi's store at `roots`, as on a machine with only pi. */
const piLayer = (roots: readonly string[]): Layer.Layer<AgentTranscripts> =>
  transcriptsLayer([{ harness: "pi", copies: piTranscriptCopies, store: piTranscriptStore(roots) }]);

const inTemp = async (body: (root: string) => Promise<void>): Promise<void> => {
  const root = await testTempDir("pi-transcripts");
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};
const piSession = (cwd: string, id: string, said: string): string =>
  [
    { type: "session", version: 3, id, timestamp: "2026-11-01T10:00:00.000Z", cwd },
    {
      type: "model_change",
      id: "m1",
      parentId: null,
      timestamp: "2026-11-01T10:00:01.000Z",
      provider: "deepseek",
      modelId: "flash",
    },
    {
      type: "message",
      id: "s1",
      parentId: "m1",
      timestamp: "2026-11-01T10:00:01.000Z",
      message: { role: "system", content: "", timestamp: 1 },
    },
    {
      type: "message",
      id: "u1",
      parentId: "s1",
      timestamp: "2026-11-01T10:00:02.000Z",
      message: { role: "user", content: [{ type: "text", text: said }], timestamp: 2 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "2026-11-01T10:00:03.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Let me look." },
          { type: "text", text: "Reading the plan." },
          { type: "toolCall", id: "c1", name: "read", arguments: { path: "PLAN.md" } },
        ],
        timestamp: 3,
      },
    },
    {
      type: "message",
      id: "t1",
      parentId: "a1",
      timestamp: "2026-11-01T10:00:04.000Z",
      message: {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "read",
        content: [{ type: "text", text: "# Plan" }],
        isError: false,
        timestamp: 4,
      },
    },
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n") + "\n";

test("pi's session directory is the path with its separators turned into dashes", () => {
  expect(piSessionDirectoryName("/home/me/corvi/changes/fix-it")).toBe("--home-me-corvi-changes-fix-it--");
});
test("a pi session reads as a conversation: what was said, thought, called and answered", () => {
  const transcript = parsePiSession(piSession("/changes/x", "s-1", "Please refine the plan"), {
    id: "pi/a.jsonl",
    where: "",
  });
  expect(transcript.summary).toMatchObject({
    harness: "pi",
    sessionId: "s-1",
    cwd: "/changes/x",
    title: "Please refine the plan",
    startedAt: "2026-11-01T10:00:00.000Z",
  });
  expect(transcript.entries.map((entry) => entry._tag)).toEqual([
    "Note",
    "Message",
    "Thinking",
    "Message",
    "ToolCall",
    "ToolResult",
  ]);
  expect(transcript.entries[4]).toMatchObject({ _tag: "ToolCall", name: "read" });
  expect(transcript.entries[5]).toMatchObject({ _tag: "ToolResult", output: "# Plan", error: false });
});

test("collecting copies the sessions that ran in the change and below it — and not a change whose name only starts the same", () =>
  inTemp(async (root) => {
    const sessions = join(root, "pi-sessions");
    const change = join(root, "changes", "fix");
    const write = async (cwd: string, file: string, said: string): Promise<string> => {
      const dir = join(sessions, piSessionDirectoryName(cwd));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, file), piSession(cwd, file, said));
      return join(dir, file);
    };
    const own = await write(change, "1_own.jsonl", "the change's own");
    await write(join(change, "corvi"), "2_worktree.jsonl", "in the worktree");
    await write(join(change, "subagents", "reviewer-1"), "3_subagent.jsonl", "a reviewer");
    // `fix-more` shares the prefix `--…-fix-`: its header says it is somebody else's.
    await write(`${change}-more`, "4_other.jsonl", "another change");
    await mkdir(change, { recursive: true });
    const to = join(change, "transcripts");
    const program = Effect.gen(function* () {
      const transcripts = yield* AgentTranscripts;
      const collected = yield* transcripts.collect({
        from: AbsolutePath.make(change),
        to: AbsolutePath.make(to),
      });
      // Idempotent: a second collection replaces the copies rather than adding to them.
      yield* transcripts.collect({ from: AbsolutePath.make(change), to: AbsolutePath.make(to) });
      const listed = yield* transcripts.list(AbsolutePath.make(to));
      const one = yield* transcripts.read(AbsolutePath.make(to), "pi/subagents/reviewer-1/3_subagent.jsonl");
      const escape = yield* transcripts.read(AbsolutePath.make(to), "../change.json").pipe(Effect.result);
      return { collected, listed, one, escape };
    });
    const { collected, listed, one, escape } = await Effect.runPromise(
      program.pipe(Effect.provide(piLayer([sessions, join(root, "absent")]))),
    );
    expect(collected).toEqual({ copied: 3, notes: [] });
    expect(listed.map((summary) => [summary.id, summary.where]).sort()).toEqual([
      ["pi/1_own.jsonl", ""],
      ["pi/corvi/2_worktree.jsonl", "corvi"],
      ["pi/subagents/reviewer-1/3_subagent.jsonl", "subagents/reviewer-1"],
    ]);
    expect(one.summary.title).toBe("a reviewer");
    expect(escape._tag).toBe("Failure");
    // The harness's own file is only read.
    expect(await readFile(own, "utf8")).toContain("the change's own");
  }));

test("collecting for a change directory that is gone still finds pi's sessions by their header", () =>
  inTemp(async (root) => {
    const sessions = join(root, "pi-sessions");
    const gone = join(root, "changes", "old");
    const dir = join(sessions, piSessionDirectoryName(gone));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "1.jsonl"), piSession(gone, "1", "long ago"));
    const to = join(root, "archive", "old", "transcripts");
    const collected = await Effect.runPromise(
      Effect.flatMap(AgentTranscripts, (transcripts) =>
        transcripts.collect({ from: AbsolutePath.make(gone), to: AbsolutePath.make(to) }),
      ).pipe(Effect.provide(piLayer([sessions]))),
    );
    expect(collected.copied).toBe(1);
    expect(await readFile(join(to, "pi", "1.jsonl"), "utf8")).toContain("long ago");
  }));
test("pi's session roots follow its environment and settings", () =>
  inTemp(async (root) => {
    const agent = join(root, "agent");
    await mkdir(agent, { recursive: true });
    await writeFile(join(agent, "settings.json"), JSON.stringify({ sessionDir: "~/elsewhere" }));
    const roots = await Effect.runPromise(
      piSessionRoots({ PI_CODING_AGENT_DIR: agent, PI_CODING_AGENT_SESSION_DIR: "/explicit" }, "/home/me"),
    );
    expect(roots).toEqual(["/explicit", "/home/me/elsewhere", join(agent, "sessions")]);
    const defaults = await Effect.runPromise(piSessionRoots({}, root));
    expect(defaults).toEqual([join(root, ".pi", "agent", "sessions")]);
  }));

test("the sessions to resume are the change's own, without its subagents', another change's or one where nothing was said", () =>
  inTemp(async (root) => {
    const sessions = join(root, "pi-sessions");
    const change = join(root, "changes", "fix");
    const piFile = async (cwd: string, file: string, said: string, day: number): Promise<void> => {
      const dir = join(sessions, piSessionDirectoryName(cwd));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, file), piSession(cwd, file.replace(".jsonl", ""), said));
      const when = new Date(Date.UTC(2026, 10, day));
      await utimes(join(dir, file), when, when);
    };
    await piFile(change, "own.jsonl", "the change's own", 3);
    // Started and left before anything was said: only its header and model.
    const quiet = join(sessions, piSessionDirectoryName(change), "quiet.jsonl");
    await writeFile(quiet, piSession(change, "quiet", "x").split("\n").slice(0, 2).join("\n") + "\n");
    await piFile(join(change, "subagents", "reviewer-1"), "sub.jsonl", "a reviewer", 9);
    await piFile(`${change}-more`, "other.jsonl", "another change", 9);
    await mkdir(join(change, "subagents"), { recursive: true });
    const listed = await Effect.runPromise(
      Effect.flatMap(AgentTranscripts, (transcripts) =>
        transcripts.sessions({
          from: AbsolutePath.make(change),
          exclude: [AbsolutePath.make(join(change, "subagents"))],
        }),
      ).pipe(
        // The same root twice is one set of sessions.
        Effect.provide(piLayer([sessions, `${sessions}/`])),
      ),
    );
    expect(listed).toEqual([
      {
        harness: "pi",
        sessionId: "own",
        cwd: change,
        where: "",
        title: "the change's own",
        updatedAt: "2026-11-03T00:00:00.000Z",
      },
    ]);
  }));
