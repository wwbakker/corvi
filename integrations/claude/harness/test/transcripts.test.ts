/** Claude Code's sessions: how a session file reads, where Claude Code keeps them (an Omarchy
 * account's beside the main one), and what its store copies and offers to resume. */
import { expect, test } from "bun:test";
import { chmod, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, type Layer } from "effect";

import { testTempDir } from "@corvi/test-support/temp";
import { AbsolutePath } from "@corvi/contracts/paths";
import { AgentTranscripts } from "@corvi/agents/transcripts";
import { transcriptsLayer } from "@corvi/agents/node";
import { claudeProjectDirectoryName, parseClaudeSession } from "../src/transcriptFormat.ts";
import {
  claudeProjectsRoots,
  claudeTranscriptCopies,
  claudeTranscriptStore,
} from "../src/node/transcripts.ts";

/** The transcripts over Claude Code's store at `roots`, as on a machine with only Claude Code. */
const claudeLayer = (roots: readonly string[]): Layer.Layer<AgentTranscripts> =>
  transcriptsLayer([
    { harness: "claude", copies: claudeTranscriptCopies, store: claudeTranscriptStore(roots) },
  ]);

const inTemp = async (body: (root: string) => Promise<void>): Promise<void> => {
  const root = await testTempDir("claude-transcripts");
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};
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
      }).pipe(Effect.provide(claudeLayer([projects]))),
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
      ).pipe(Effect.provide(claudeLayer([]))),
    );
    expect(one.summary.title).toBe("Titled: in the worktree");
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
      }).pipe(Effect.provide(claudeLayer(roots))),
    );
    expect(listed.map((summary) => summary.id).sort()).toEqual(["claude/main.jsonl", "claude/work.jsonl"]);
  }));

test("the sessions to resume are the change's own, without its copies", () =>
  inTemp(async (root) => {
    const projects = join(root, "claude", "projects");
    const change = join(root, "changes", "fix");
    const claudeFile = async (cwd: string, id: string, said: string, day: number): Promise<void> => {
      const dir = join(projects, claudeProjectDirectoryName(cwd));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${id}.jsonl`), claudeSession(cwd, id, said));
      const when = new Date(Date.UTC(2026, 10, day));
      await utimes(join(dir, `${id}.jsonl`), when, when);
    };
    await claudeFile(join(change, "corvi"), "c-worktree", "in the worktree", 5);
    await claudeFile(join(change, "transcripts", "claude"), "c-copy", "a copy", 9);
    await mkdir(join(change, "corvi"), { recursive: true });
    const listed = await Effect.runPromise(
      Effect.flatMap(AgentTranscripts, (transcripts) =>
        transcripts.sessions({
          from: AbsolutePath.make(change),
          // A trailing separator names the same directory.
          exclude: [AbsolutePath.make(`${join(change, "transcripts")}/`)],
        }),
      ).pipe(Effect.provide(claudeLayer([projects]))),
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
    ]);
  }));
