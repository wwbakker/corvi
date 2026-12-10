import { testTempDir } from "@corvi/test-support/temp";
import { expect, test } from "bun:test";
import { captureErrors } from "@corvi/test-support/console";
import { chmod, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { AbsolutePath } from "@corvi/contracts/paths";
import {
  AgentTranscripts,
  claudeProjectDirectoryName,
  parseClaudeSession,
  parseOpencodeExport,
  parseOpencodeSessionList,
  parsePiSession,
  piSessionDirectoryName,
  TranscriptError,
} from "../src/transcripts.ts";
import {
  claudeProjectsRoots,
  piSessionRoots,
  transcriptsLayer,
  type OpencodeCli,
} from "../src/node/transcripts.ts";
const inTemp = async (body: (root: string) => Promise<void>): Promise<void> => {
  const root = await testTempDir("transcripts");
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
/** A Claude Code session file: bookkeeping lines first (no working directory), then the
 * conversation — split one content block per entry, as Claude Code writes it. */
const claudeSession = (cwd: string, id: string, said: string): string =>
  [
    { type: "last-prompt", lastPrompt: said, sessionId: id },
    { type: "permission-mode", permissionMode: "default", sessionId: id },
    {
      type: "user",
      sessionId: id,
      cwd,
      isMeta: true,
      timestamp: "2026-11-01T09:59:59.000Z",
      message: { role: "user", content: "<local-command-caveat>…</local-command-caveat>" },
    },
    {
      type: "user",
      sessionId: id,
      cwd,
      timestamp: "2026-11-01T10:00:02.000Z",
      message: { role: "user", content: said },
    },
    {
      type: "assistant",
      sessionId: id,
      cwd,
      timestamp: "2026-11-01T10:00:03.000Z",
      message: { role: "assistant", content: [{ type: "thinking", thinking: "Let me look." }] },
    },
    {
      type: "assistant",
      sessionId: id,
      cwd,
      timestamp: "2026-11-01T10:00:03.500Z",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "PLAN.md" } }],
      },
    },
    {
      type: "user",
      sessionId: id,
      cwd,
      timestamp: "2026-11-01T10:00:04.000Z",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "# Plan", is_error: false }],
      },
    },
    {
      type: "assistant",
      sessionId: id,
      cwd,
      isSidechain: true,
      timestamp: "2026-11-01T10:00:04.500Z",
      message: { role: "assistant", content: [{ type: "text", text: "a side chain" }] },
    },
    {
      type: "assistant",
      sessionId: id,
      cwd,
      timestamp: "2026-11-01T10:00:05.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Read the plan." }] },
    },
    { type: "ai-title", aiTitle: `Titled: ${said}`, sessionId: id },
    "{ not json",
  ]
    .map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)))
    .join("\n") + "\n";

test("a Claude Code session reads as a conversation, without its bookkeeping, meta or side chains", () => {
  const read = parseClaudeSession(claudeSession("/work/change", "c-1", "Read the plan"), {
    id: "claude/c-1.jsonl",
    where: "",
  });
  expect(read.summary).toEqual({
    id: "claude/c-1.jsonl",
    harness: "claude",
    sessionId: "c-1",
    cwd: "/work/change",
    where: "",
    title: "Titled: Read the plan",
    startedAt: "2026-11-01T09:59:59.000Z",
    entries: 5,
  });
  expect(read.entries.map((entry) => entry._tag)).toEqual([
    "Message",
    "Thinking",
    "ToolCall",
    "ToolResult",
    "Message",
  ]);
  const result = read.entries[3];
  expect(result?._tag === "ToolResult" && result.name).toBe("Read");
  expect(claudeProjectDirectoryName("/home/me/corvi/changes/fix_1.x")).toBe("-home-me-corvi-changes-fix-1-x");
});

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
      program.pipe(
        Effect.provide(transcriptsLayer({ piSessionRoots: [sessions, join(root, "absent")], opencode })),
      ),
    );
    expect(collected).toEqual({ copied: 4, notes: [] });
    expect(listed.map((summary) => [summary.id, summary.where]).sort()).toEqual([
      ["opencode/ses_a.json", ""],
      ["pi/1_own.jsonl", ""],
      ["pi/corvi/2_worktree.jsonl", "corvi"],
      ["pi/subagents/reviewer-1/3_subagent.jsonl", "subagents/reviewer-1"],
    ]);
    expect(one.summary.title).toBe("a reviewer");
    expect(escape._tag).toBe("Failure");
    // The harness's own file is only read.
    expect(await readFile(own, "utf8")).toContain("the change's own");
  }));
test("collecting copies Claude Code's sessions that ran in the change, confirmed by their working directory", () =>
  inTemp(async (root) => {
    const projects = join(root, "claude", "projects");
    const change = join(root, "changes", "fix");
    const write = async (cwd: string, file: string, said: string): Promise<void> => {
      const dir = join(projects, claudeProjectDirectoryName(cwd));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, file), claudeSession(cwd, file.replace(".jsonl", ""), said));
    };
    await write(change, "own.jsonl", "the change's own");
    await write(join(change, "corvi"), "worktree.jsonl", "in the worktree");
    // `fix-more` shares the directory prefix; its entries say it is somebody else's.
    await write(`${change}-more`, "other.jsonl", "another change");
    // A path long enough that Claude Code cuts its directory name and adds a hash.
    const deep = join(change, "corvi", "a".repeat(120), "b".repeat(120));
    const cut = join(projects, `${claudeProjectDirectoryName(deep).slice(0, 200)}-1a2b3c`);
    await mkdir(cut, { recursive: true });
    await writeFile(join(cut, "deep.jsonl"), claudeSession(deep, "deep", "deep inside"));
    // A subagent's side chain lives in a folder beside the session, and is not a session.
    await mkdir(join(projects, claudeProjectDirectoryName(change), "own", "subagents"), { recursive: true });
    await writeFile(
      join(projects, claudeProjectDirectoryName(change), "own", "subagents", "agent-1.jsonl"),
      claudeSession(change, "agent-1", "a side chain"),
    );
    await mkdir(change, { recursive: true });
    const to = join(change, "transcripts");
    const listed = await Effect.runPromise(
      Effect.gen(function* () {
        const transcripts = yield* AgentTranscripts;
        const collected = yield* transcripts.collect({
          from: AbsolutePath.make(change),
          to: AbsolutePath.make(to),
        });
        expect(collected).toEqual({ copied: 3, notes: [] });
        return yield* transcripts.list(AbsolutePath.make(to));
      }).pipe(Effect.provide(transcriptsLayer({ piSessionRoots: [], claudeProjectsRoots: [projects] }))),
    );
    expect(listed.map((summary) => [summary.id, summary.where, summary.harness]).sort()).toEqual([
      [
        `claude/corvi/${"a".repeat(120)}/${"b".repeat(120)}/deep.jsonl`,
        `corvi/${"a".repeat(120)}/${"b".repeat(120)}`,
        "claude",
      ],
      ["claude/corvi/worktree.jsonl", "corvi", "claude"],
      ["claude/own.jsonl", "", "claude"],
    ]);
    const one = await Effect.runPromise(
      Effect.flatMap(AgentTranscripts, (transcripts) =>
        transcripts.read(AbsolutePath.make(to), "claude/corvi/worktree.jsonl"),
      ).pipe(Effect.provide(transcriptsLayer({ piSessionRoots: [] }))),
    );
    expect(one.summary.title).toBe("Titled: in the worktree");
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
      ).pipe(Effect.provide(transcriptsLayer({ piSessionRoots: [sessions] }))),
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

test("the sessions to resume are the change's own, newest first, without its subagents' or copies", () =>
  inTemp(async (root) => {
    const sessions = join(root, "pi-sessions");
    const projects = join(root, "claude", "projects");
    const change = join(root, "changes", "fix");
    const piFile = async (cwd: string, file: string, said: string, day: number): Promise<void> => {
      const dir = join(sessions, piSessionDirectoryName(cwd));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, file), piSession(cwd, file.replace(".jsonl", ""), said));
      const when = new Date(Date.UTC(2026, 10, day));
      await utimes(join(dir, file), when, when);
    };
    const claudeFile = async (cwd: string, id: string, said: string, day: number): Promise<void> => {
      const dir = join(projects, claudeProjectDirectoryName(cwd));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${id}.jsonl`), claudeSession(cwd, id, said));
      const when = new Date(Date.UTC(2026, 10, day));
      await utimes(join(dir, `${id}.jsonl`), when, when);
    };
    await piFile(change, "own.jsonl", "the change's own", 3);
    // Started and left before anything was said: only its header and model.
    const quiet = join(sessions, piSessionDirectoryName(change), "quiet.jsonl");
    await writeFile(quiet, piSession(change, "quiet", "x").split("\n").slice(0, 2).join("\n") + "\n");
    await piFile(join(change, "subagents", "reviewer-1"), "sub.jsonl", "a reviewer", 9);
    await piFile(`${change}-more`, "other.jsonl", "another change", 9);
    await claudeFile(join(change, "corvi"), "c-worktree", "in the worktree", 5);
    await claudeFile(join(change, "transcripts", "claude"), "c-copy", "a copy", 9);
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
          // A trailing separator names the same directory; one outside the change leaves nothing out.
          exclude: [
            AbsolutePath.make(`${join(change, "subagents")}/`),
            AbsolutePath.make(join(change, "transcripts")),
            AbsolutePath.make("/"),
          ],
        }),
      ).pipe(
        Effect.provide(
          // The same root twice is one set of sessions.
          transcriptsLayer({
            piSessionRoots: [sessions, `${sessions}/`],
            claudeProjectsRoots: [projects],
            opencode,
          }),
        ),
      ),
    );
    expect(listed).toEqual([
      {
        harness: "claude",
        sessionId: "c-worktree",
        cwd: join(change, "corvi"),
        where: "corvi",
        title: "Titled: in the worktree",
        updatedAt: "2026-11-05T00:00:00.000Z",
      },
      {
        harness: "opencode",
        sessionId: "ses_a",
        cwd: change,
        where: "",
        title: "opencode work",
        updatedAt: "2026-11-04T00:00:00.000Z",
      },
      {
        harness: "pi",
        sessionId: "own",
        cwd: change,
        where: "",
        title: "the change's own",
        updatedAt: "2026-11-03T00:00:00.000Z",
      },
    ]);
    // Asked in the change and its checkout, never in the subagents' directory.
    expect(asked.sort()).toEqual([change, join(change, "corvi")].sort());
  }));

test("a harness whose store cannot be read leaves the other harnesses' sessions", () =>
  inTemp(async (root) => {
    using errors = captureErrors();
    const sessions = join(root, "pi-sessions");
    const change = join(root, "changes", "fix");
    const dir = join(sessions, piSessionDirectoryName(change));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "own.jsonl"), piSession(change, "own", "hello"));
    await mkdir(change, { recursive: true });
    // An empty change directory is still asked about, and its failure leaves pi's sessions.
    let asked = 0;
    const opencode: OpencodeCli = {
      listSessions: () => {
        asked += 1;
        return Effect.fail(new TranscriptError({ message: "opencode broke" }));
      },
      exportSession: () => Effect.die(new Error("not used")),
    };
    const listed = await Effect.runPromise(
      Effect.flatMap(AgentTranscripts, (transcripts) =>
        transcripts.sessions({ from: AbsolutePath.make(change), exclude: [] }),
      ).pipe(Effect.provide(transcriptsLayer({ piSessionRoots: [sessions], opencode }))),
    );
    expect(listed.map((session) => [session.harness, session.sessionId])).toEqual([["pi", "own"]]);
    expect(asked).toBe(1);
    expect(errors.lines).toEqual(["opencode sessions: opencode broke"]);
  }));

test("the sessions of the selected Omarchy account are collected beside the main account's", () =>
  inTemp(async (root) => {
    // Omarchy's dispatcher first on PATH, and its helper naming the account's own configuration:
    // the server's environment has no CLAUDE_CONFIG_DIR, as the dispatcher sets it only for claude.
    const bin = join(root, "omarchy", "agent-accounts", "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const helper = join(bin, "omarchy-agent-account-home");
    const account = join(root, "accounts", "work");
    await writeFile(helper, `#!/bin/sh\n[ "$1" = claude ] && printf '%s\\n' '${account}'\n`);
    await chmod(helper, 0o755);
    const home = join(root, "home");
    const env = { PATH: `${bin}:/usr/bin:/bin` };

    const roots = await Effect.runPromise(claudeProjectsRoots(env, home));
    expect(roots).toEqual([join(home, ".claude", "projects"), join(account, "projects")]);
    // Without the dispatcher there is one place, and an environment that names it is believed.
    expect(await Effect.runPromise(claudeProjectsRoots({ PATH: "/usr/bin:/bin" }, home))).toEqual([
      join(home, ".claude", "projects"),
    ]);
    expect(
      await Effect.runPromise(claudeProjectsRoots({ ...env, CLAUDE_CONFIG_DIR: account }, home)),
    ).toEqual([join(account, "projects")]);

    const change = join(root, "changes", "fix");
    const write = async (projects: string, file: string, said: string): Promise<void> => {
      const dir = join(projects, claudeProjectDirectoryName(change));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, file), claudeSession(change, file.replace(".jsonl", ""), said));
    };
    await write(join(home, ".claude", "projects"), "main.jsonl", "under the main account");
    await write(join(account, "projects"), "work.jsonl", "under the work account");
    await mkdir(change, { recursive: true });
    const to = join(change, "transcripts");
    const listed = await Effect.runPromise(
      Effect.gen(function* () {
        const transcripts = yield* AgentTranscripts;
        const collected = yield* transcripts.collect({
          from: AbsolutePath.make(change),
          to: AbsolutePath.make(to),
        });
        expect(collected).toEqual({ copied: 2, notes: [] });
        return yield* transcripts.list(AbsolutePath.make(to));
      }).pipe(Effect.provide(transcriptsLayer({ piSessionRoots: [], claudeProjectsRoots: roots }))),
    );
    expect(listed.map((summary) => summary.id).sort()).toEqual(["claude/main.jsonl", "claude/work.jsonl"]);
  }));
