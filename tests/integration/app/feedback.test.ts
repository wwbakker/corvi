import { afterAll, beforeAll, expect, test } from "bun:test";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";

import { makeCorviClient } from "@corvi/client";
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";

import {
  createChange,
  currentDirOf,
  PLAN_FILE,
  readChange,
} from "../../../apps/server/src/change/server/index.ts";
import { feedbackRoutes } from "../../../apps/server/src/feedback/routes.ts";
import { CHANGE_IMAGES_DIR } from "../../../apps/server/src/feedback/server/convert.ts";
import { feedbackDirectory, whileConverting } from "../../../apps/server/src/feedback/server/store.ts";
import { changeOwner, ownerKey } from "../../../apps/server/src/terminals/server/owner.ts";
import { save as saveWindows } from "../../../apps/server/src/terminals/server/registry.ts";
import { setStatus } from "../../../apps/server/src/terminals/server/status.ts";
import { MCP_SURFACE } from "../../../apps/cli-and-mcp/src/mcp/tools.ts";
import {
  operationNamed,
  perform,
  prepare,
  type OperationContext,
} from "../../../apps/cli-and-mcp/src/operations/index.ts";
import { CliFailure, EXIT } from "../../../apps/cli-and-mcp/src/errors.ts";
import {
  checkoutsOf,
  loggedKinds,
  runEffect,
  useOwnChangeRoot,
  withRuntimeConfig,
  gitRepo,
  routeFetchOf,
} from "../helpers.ts";

/**
 * Feedback: per-workspace storage, auto-filled context metadata from changes and terminal
 * sessions, image upload / path copy / serving / deletion, converting into an Ideation change,
 * hard delete, and the CLI/MCP operations (which require a change context).
 */

const routeFetch = routeFetchOf(feedbackRoutes);

const client = makeCorviClient({ baseUrl: "http://127.0.0.1:4000", fetch: routeFetch });

let tmp: string;
let repo: string;
let sampleImage: string;
const previousData = process.env.CORVI_WORKSPACES_DATA;

beforeAll(async () => {
  tmp = await useOwnChangeRoot("feedback");
  process.env.CORVI_WORKSPACES_DATA = join(tmp, "workspaces-data");
  repo = await gitRepo(tmp, "sample-repo");

  const imgDir = join(tmp, "shots");
  await mkdir(imgDir, { recursive: true });
  sampleImage = join(imgDir, "shot.png");
  // Minimal 1x1 PNG bytes.
  await writeFile(
    sampleImage,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
});

afterAll(async () => {
  if (previousData === undefined) delete process.env.CORVI_WORKSPACES_DATA;
  else process.env.CORVI_WORKSPACES_DATA = previousData;
  await rm(tmp, { recursive: true, force: true });
});

test("create, list, filter, update, images and hard delete are scoped per workspace", async () => {
  await withRuntimeConfig(
    {
      workspaces: [
        { id: "ws-a", name: "Alpha" },
        { id: "ws-b", name: "Beta" },
      ],
    },
    async () => {
      const first = await client.feedback.create(
        { description: "First idea", tags: ["ui", " ui ", ""] },
        { workspace: "ws-a" },
      );
      expect(first.kind).toBe("idea");
      expect(first.status).toBe("open");
      expect(first.source).toBe("user");
      expect(first.tags).toEqual(["ui"]);
      expect(first.metadata.workspace).toBe("ws-a");
      expect(first.metadata.machine).toBeTruthy();

      const second = await client.feedback.create(
        {
          description: "Second issue",
          kind: "issue",
          source: "agent",
          details: "```sh\nfail\n```",
          tags: ["cli"],
        },
        { workspace: "ws-a" },
      );
      expect(second.kind).toBe("issue");
      expect(second.source).toBe("agent");

      const other = await client.feedback.create({ description: "Beta only" }, { workspace: "ws-b" });
      expect(other.metadata.workspace).toBe("ws-b");

      // Workspace A sees only its own entries, newest first.
      const listA = await client.feedback.list({ workspace: "ws-a" });
      expect(listA.entries.map((e) => e.id)).toEqual([second.id, first.id]);

      // Filtering by kind and tag.
      const onlyIssues = await client.feedback.list({ workspace: "ws-a" }, { kind: "issue" });
      expect(onlyIssues.entries.map((e) => e.id)).toEqual([second.id]);
      const onlyUi = await client.feedback.list({ workspace: "ws-a" }, { tag: "ui" });
      expect(onlyUi.entries.map((e) => e.id)).toEqual([first.id]);

      // Upload, serve, and remove an image.
      const bytes = await readFile(sampleImage);
      const withImg = await client.feedback.uploadImage(
        first.id,
        "paste-1.png",
        new Blob([bytes], { type: "image/png" }),
        { workspace: "ws-a" },
      );
      expect(withImg.images).toEqual(["paste-1.png"]);

      const served = await routeFetch(
        `/api/feedback/${encodeURIComponent(first.id)}/images/paste-1.png?workspace=ws-a`,
      );
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await served.arrayBuffer())).toEqual(bytes);

      // Update fields and metadata; null clears optional fields.
      const updated = await client.feedback.update(
        first.id,
        {
          description: "Refined idea",
          status: "dismissed",
          details: "Some details",
          metadata: { harness: "pi", agent: "claude", repositories: checkoutsOf([repo]) },
        },
        { workspace: "ws-a" },
      );
      expect(updated.description).toBe("Refined idea");
      expect(updated.status).toBe("dismissed");
      expect(updated.details).toBe("Some details");
      expect(updated.metadata.harness).toBe("pi");
      expect(updated.metadata.agent).toBe("claude");
      expect(updated.metadata.repositories).toEqual(checkoutsOf([repo]));

      const cleared = await client.feedback.update(
        first.id,
        { details: null, metadata: { agent: null } },
        { workspace: "ws-a" },
      );
      expect(cleared.details).toBeUndefined();
      expect(cleared.metadata.agent).toBeUndefined();

      // Hard delete removes both JSON and image directory.
      const dir = await runEffect(feedbackDirectory("ws-a"));
      expect(existsSync(join(dir, `${first.id}.json`))).toBe(true);
      expect(existsSync(join(dir, first.id, "paste-1.png"))).toBe(true);

      await client.feedback.delete(first.id, { workspace: "ws-a" });
      expect(existsSync(join(dir, `${first.id}.json`))).toBe(false);
      expect(existsSync(join(dir, first.id))).toBe(false);
    },
  );
});

test("an empty image upload is refused and stores no file", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "empty-upload", name: "Empty" }] }, async () => {
    const entry = await client.feedback.create(
      { description: "Has one image" },
      { workspace: "empty-upload" },
    );
    await client.feedback.uploadImage(entry.id, "kept.png", new Blob([await readFile(sampleImage)]), {
      workspace: "empty-upload",
    });
    // The server gives a bodyless POST an empty body, never a null one, so the route has to read
    // it to know there is nothing.
    const empty = await routeFetch(
      `/api/feedback/${encodeURIComponent(entry.id)}/images?name=empty.png&workspace=empty-upload`,
      { method: "POST" },
    );
    expect(empty.status).toBe(400);
    expect(await readdir(join(await runEffect(feedbackDirectory("empty-upload")), entry.id))).toEqual([
      "kept.png",
    ]);
    expect((await client.feedback.get(entry.id, { workspace: "empty-upload" })).images).toEqual(["kept.png"]);
  });
});

test("agent submission auto-fills change, repositories, harness, agent and session, and converts to an idea change", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "work", name: "Work" }] }, async () => {
    const sourceChange = await runEffect(
      createChange({
        id: "PROJ-SRC",
        workspace: "work",
        state: "Ideation",
        // The source change works in place on an existing branch: an entry takes the repository
        // and its branches, not the checkout itself.
        checkouts: [
          {
            path: repo,
            location: "original",
            branch: { kind: "existing", name: "main" },
            base: "main",
            target: "main",
          },
        ],
      }),
    );
    saveWindows(ownerKey(changeOwner(sourceChange.id)), [
      {
        id: "win-1",
        worker: LOCAL_WORKER,
        backend: "host",
        panes: ["sess-42"],
        activePane: "sess-42",
        harness: "agy-default",
        active: true,
        activity: false,
        createdAt: new Date().toISOString(),
      },
    ]);
    setStatus("sess-42", 3, {
      state: "working",
      name: "agy",
      sessionName: "Fix build scripts",
      at: new Date().toISOString(),
    });

    const entry = await client.feedback.create(
      {
        description: "Build script fails on fresh worktree",
        source: "agent",
        details: "Ran `bun run build` and got ENOENT.",
        tags: ["build"],
        change: sourceChange.id,
        session: { sessionId: "sess-42", incarnation: 3 },
        imagePaths: [sampleImage],
      },
      { change: sourceChange.id },
    );

    expect(entry.kind).toBe("issue");
    expect(entry.source).toBe("agent");
    expect(entry.images).toEqual(["shot.png"]);
    expect(entry.metadata.workspace).toBe("work");
    expect(entry.metadata.changeId).toBe("PROJ-SRC");
    expect(entry.metadata.repositories).toEqual([
      {
        path: repo,
        location: "new",
        kind: "clone",
        branch: { kind: "change" },
        base: "main",
        target: "main",
      },
    ]);
    expect(entry.metadata.harness).toBe("agy-default");
    expect(entry.metadata.agent).toBe("agy");
    expect(entry.metadata.sessionName).toBe("Fix build scripts");

    // Convert to an Ideation change.
    const converted = await client.feedback.convert(entry.id, {}, { change: sourceChange.id });
    expect(converted.entry.status).toBe("done");
    expect(converted.entry.convertedTo).toBe(converted.changeId);

    const newChange = await runEffect(readChange(converted.changeId));
    expect(newChange).not.toBeNull();
    expect(newChange!.state).toBe("Ideation");
    expect(newChange!.workspace).toBe("work");
    expect(newChange!.title).toBe("Build script fails on fresh worktree");
    expect(newChange!.checkouts?.map((c) => c.path)).toEqual([repo]);

    const newDir = await runEffect(currentDirOf(converted.changeId));
    expect(newDir).not.toBeNull();
    const plan = await readFile(join(newDir!, PLAN_FILE), "utf8");
    expect(plan).toContain("# Build script fails on fresh worktree");
    expect(plan).toContain("Ran `bun run build` and got ENOENT.");
    expect(plan).toContain(`![shot.png](${CHANGE_IMAGES_DIR}/shot.png)`);
    expect(existsSync(join(newDir!, CHANGE_IMAGES_DIR, "shot.png"))).toBe(true);

    // Converting a second time is refused with 409.
    await expect(client.feedback.convert(entry.id, {}, { change: sourceChange.id })).rejects.toMatchObject({
      status: 409,
    });
  });
});

test("an entry converted twice at once becomes one change, and one whose convert failed converts again", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "twice", name: "Twice" }] }, async () => {
    const at = { workspace: "twice" };
    const entry = await client.feedback.create({ description: "Converted twice at once" }, at);
    const other = await client.feedback.create({ description: "Merged meanwhile" }, at);

    // A convert that fails gives the entry back; while it runs, no other convert, merge or delete gets it.
    const failed = runEffect(
      whileConverting("twice", entry.id, () =>
        Effect.promise(async () => {
          await expect(client.feedback.convert(entry.id, {}, at)).rejects.toMatchObject({ status: 409 });
          await expect(client.feedback.merge(entry.id, [other.id], at)).rejects.toMatchObject({
            status: 400,
          });
          await expect(client.feedback.merge(other.id, [entry.id], at)).rejects.toMatchObject({
            status: 400,
          });
          await expect(client.feedback.delete(entry.id, at)).rejects.toMatchObject({ status: 409 });
        }).pipe(Effect.andThen(Effect.fail(new Error("the convert failed")))),
      ),
    );
    await expect(failed).rejects.toThrow("the convert failed");

    const both = await Promise.allSettled([
      client.feedback.convert(entry.id, {}, at),
      client.feedback.convert(entry.id, {}, at),
    ]);
    const converted = both.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
    const refused = both.flatMap((one) => (one.status === "rejected" ? [one.reason] : []));
    expect(converted.map((one) => one.changeId)).toEqual(["converted-twice-at-once"]);
    expect(refused).toMatchObject([{ status: 409 }]);
    expect((await client.feedback.get(entry.id, at)).convertedTo).toBe("converted-twice-at-once");
    expect(await runEffect(readChange("converted-twice-at-once-2"))).toBeNull();
  });
});

test("a convert that fails before its checkouts leaves no change, and the entry converts again", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "retry", name: "Retry" }] }, async () => {
    const at = { workspace: "retry" };
    const entry = await client.feedback.create({ description: "Converted at the second try" }, at);
    const image = new Blob([await readFile(sampleImage)], { type: "image/png" });
    await client.feedback.uploadImage(entry.id, "shot.png", image, at);
    const stored = join(await runEffect(feedbackDirectory("retry")), entry.id, "shot.png");
    await rm(stored);

    await expect(client.feedback.convert(entry.id, {}, at)).rejects.toMatchObject({ status: 500 });
    expect(await runEffect(currentDirOf("converted-at-the-second-try"))).toBeNull();
    const kept = await client.feedback.get(entry.id, at);
    expect([kept.status, kept.convertedTo]).toEqual(["open", undefined]);

    await writeFile(stored, await readFile(sampleImage));
    const converted = await client.feedback.convert(entry.id, {}, at);
    expect(converted.changeId).toBe("converted-at-the-second-try");
  });
});

// Root may write anywhere, so nothing would fail.
test.skipIf(process.getuid?.() === 0)(
  "an entry that cannot be marked as converted names its change",
  async () => {
    await withRuntimeConfig({ workspaces: [{ id: "unmarked", name: "Unmarked" }] }, async () => {
      const at = { workspace: "unmarked" };
      const entry = await client.feedback.create({ description: "Made but not marked" }, at);
      const directory = await runEffect(feedbackDirectory("unmarked"));
      await chmod(directory, 0o555);
      try {
        await expect(client.feedback.convert(entry.id, {}, at)).rejects.toMatchObject({
          status: 500,
          message: expect.stringContaining("became the change made-but-not-marked"),
        });
      } finally {
        await chmod(directory, 0o755);
      }
      expect(await runEffect(readChange("made-but-not-marked"))).not.toBeNull();
    });
  },
);

test("CLI/MCP feedback operations work inside a change and refuse calls outside Corvi", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "cli-ws", name: "CLI" }] }, async () => {
    const change = await runEffect(createChange({ id: "PROJ-CLI", workspace: "cli-ws", state: "Ideation" }));

    // Without a change context, create is refused with exit 2 (usage).
    const createOp = operationNamed("feedback.create");
    const rawParams = prepare(createOp, { description: "Outside corvi" }, MCP_SURFACE);
    await expect(
      perform(
        createOp,
        {
          client,
          role: { role: "none" },
          env: {},
          cwd: tmp,
          surface: MCP_SURFACE,
          rediscover: async () => {},
        },
        rawParams,
      ),
    ).rejects.toMatchObject({ exitCode: EXIT.usage } satisfies Partial<CliFailure>);

    // Inside a change, the full lifecycle works.
    const ctx: OperationContext = {
      client,
      role: { role: "change", changeId: change.id },
      env: {},
      cwd: tmp,
      rediscover: async () => {},
      surface: MCP_SURFACE,
    };
    const created = await perform(
      createOp,
      ctx,
      prepare(createOp, { description: "From tool", tags: ["mcp"] }, MCP_SURFACE),
    );
    const entry = created.value as FeedbackEntryDto;
    expect(entry.source).toBe("agent");
    expect(entry.metadata.workspace).toBe("cli-ws");

    const listOp = operationNamed("feedback.list");
    const listed = await perform(listOp, ctx, prepare(listOp, { status: "open" }, MCP_SURFACE));
    expect((listed.value as FeedbackEntryDto[]).map((e) => e.id)).toContain(entry.id);

    const statusOp = operationNamed("feedback.set-status");
    const doneRes = await perform(
      statusOp,
      ctx,
      prepare(statusOp, { id: entry.id, status: "done" }, MCP_SURFACE),
    );
    expect((doneRes.value as FeedbackEntryDto).status).toBe("done");
    expect((doneRes.value as FeedbackEntryDto).comments).toEqual([]);

    // A note goes with the status, names the agent by its pane, and reads back with both.
    setStatus("sess-note", 1, { state: "working", name: "claude", at: new Date().toISOString() });
    const inPane = { ...ctx, env: { CORVI_SESSION_ID: "sess-note", CORVI_SESSION_INCARNATION: "1" } };
    const reopened = await perform(
      statusOp,
      inPane,
      prepare(statusOp, { id: entry.id, status: "open", note: "One item is left" }, MCP_SURFACE),
    );
    const { status, comments } = reopened.value as FeedbackEntryDto;
    expect(status).toBe("open");
    expect(comments).toMatchObject([
      { source: "agent", agent: "claude", status: "open", text: "One item is left" },
    ]);
    const getOp = operationNamed("feedback.get");
    const shown = await perform(getOp, ctx, prepare(getOp, { id: entry.id }, MCP_SURFACE));
    expect(shown.human).toContain(`claude, ${comments![0]!.createdAt}, marked open: One item is left`);

    const deleteOp = operationNamed("feedback.delete");
    await perform(deleteOp, ctx, prepare(deleteOp, { id: entry.id }, MCP_SURFACE));
  });
});

test("repositories are checkout specs: given at create, validated on update, read from old path-only entries, and used as they are by convert", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "specs", name: "Specs" }] }, async () => {
    const target = { workspace: "specs" };

    // Explicit repositories win over none; a path given twice is kept once, the last spec winning.
    const entry = await client.feedback.create(
      {
        description: "Work on the checkout in place",
        repositories: [
          { path: repo, location: "new", branch: { kind: "change" } },
          { path: ` ${repo} `, location: "original", branch: { kind: "current" } },
        ],
      },
      target,
    );
    expect(entry.metadata.repositories).toEqual([
      { path: repo, location: "original", branch: { kind: "current" } },
    ]);

    // A change's repositories are the default only: explicit ones — none, here — win.
    const source = await runEffect(
      createChange({
        id: "SPECS-SRC",
        workspace: "specs",
        state: "Ideation",
        checkouts: checkoutsOf([repo]),
      }),
    );
    const none = await client.feedback.create(
      { description: "Not about its repositories", change: source.id, repositories: [] },
      target,
    );
    expect(none.metadata.changeId).toBe(source.id);
    expect(none.metadata.repositories).toEqual([]);

    // A spec no change could take is refused, on create as on update, and nothing changes.
    await expect(
      client.feedback.create(
        {
          description: "Bad spec",
          repositories: [{ path: repo, location: "original", branch: { kind: "existing", name: " " } }],
        },
        target,
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.feedback.update(
        entry.id,
        { metadata: { repositories: [{ path: repo, location: "new", branch: { kind: "current" } }] } },
        target,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect((await client.feedback.get(entry.id, target)).metadata.repositories).toEqual([
      { path: repo, location: "original", branch: { kind: "current" } },
    ]);

    // An entry written before repositories were specs holds plain paths: it reads as new worktrees
    // on the change's own branch, and takes the new shape on its next save.
    const directory = await runEffect(feedbackDirectory("specs"));
    const writeLegacy = async (id: string, description: string): Promise<string> => {
      const file = join(directory, `${id}.json`);
      await writeFile(
        file,
        JSON.stringify({
          id,
          kind: "idea",
          status: "open",
          source: "user",
          description,
          tags: [],
          images: [],
          metadata: { workspace: "specs", repositories: [` ${repo} `, " "] },
          createdAt: "2025-01-01T12:00:00.000Z",
          updatedAt: "2025-01-01T12:00:00.000Z",
        }),
      );
      return file;
    };
    const legacyId = "20250101-120000-abcd";
    const legacyFile = await writeLegacy(legacyId, "Old entry");
    const legacy = await client.feedback.get(legacyId, target);
    // A bare path from before specs becomes what a new entry would say: a clone.
    const asClone = checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" as const }));
    expect(legacy.metadata.repositories).toEqual(asClone);
    expect((await client.feedback.list(target)).entries.map((e) => e.id)).toContain(legacyId);
    await client.feedback.update(legacyId, { tags: ["old"] }, target);
    const rewritten = JSON.parse(await readFile(legacyFile, "utf8")) as FeedbackEntryDto;
    expect(rewritten.metadata.repositories).toEqual(asClone);

    // A legacy entry converts as it is on disk, never saved since: its paths are new clones on
    // the change's branch.
    const untouchedId = "20250101-120001-efgh";
    await writeLegacy(untouchedId, "Old entry never edited");
    const fromLegacy = await client.feedback.convert(untouchedId, {}, target);
    expect((await runEffect(readChange(fromLegacy.changeId)))!.checkouts).toEqual(asClone);

    // Convert gives the change the entry's specs exactly.
    const converted = await client.feedback.convert(entry.id, {}, target);
    const change = await runEffect(readChange(converted.changeId));
    expect(change!.checkouts).toEqual([{ path: repo, location: "original", branch: { kind: "current" } }]);
  });
});

test("comments: a person's and an agent's (named by its pane), listed oldest first, removable, and in the converted plan", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "talk", name: "Talk" }] }, async () => {
    const target = { workspace: "talk" };
    const entry = await client.feedback.create({ description: "Discuss me" }, target);
    expect(entry.comments).toEqual([]);

    await expect(client.feedback.comment(entry.id, { text: "  " }, target)).rejects.toMatchObject({
      status: 400,
    });

    const first = await client.feedback.comment(entry.id, { text: " Looks like a duplicate " }, target);
    expect(first.comments).toHaveLength(1);
    expect(first.comments![0]).toMatchObject({ source: "user", text: "Looks like a duplicate" });
    expect(first.comments![0]!.agent).toBeUndefined();

    setStatus("sess-talk", 1, { state: "working", name: "pi", at: new Date().toISOString() });
    const second = await client.feedback.comment(
      entry.id,
      {
        text: "Held back: waits on another change",
        source: "agent",
        session: { sessionId: "sess-talk", incarnation: 1 },
      },
      target,
    );
    expect(second.comments!.map((c) => [c.source, c.agent, c.text])).toEqual([
      ["user", undefined, "Looks like a duplicate"],
      ["agent", "pi", "Held back: waits on another change"],
    ]);

    // Search reads comments too.
    const found = await client.feedback.list(target, { q: "WAITS ON" });
    expect(found.entries.map((e) => e.id)).toEqual([entry.id]);

    const removed = await client.feedback.deleteComment(entry.id, first.comments![0]!.id, target);
    expect(removed.comments!.map((c) => c.text)).toEqual(["Held back: waits on another change"]);
    await expect(client.feedback.deleteComment(entry.id, "nope", target)).rejects.toMatchObject({
      status: 404,
    });

    await client.feedback.update(
      entry.id,
      { status: "open", note: { text: "Worth doing after all" } },
      target,
    );
    const converted = await client.feedback.convert(entry.id, {}, target);
    const plan = await readFile(
      join((await runEffect(currentDirOf(converted.changeId)))!, PLAN_FILE),
      "utf8",
    );
    expect(plan).toContain("## Comments");
    expect(plan).toContain("Held back: waits on another change");
    expect(plan).toContain(", marked open: Worth doing after all");
  });
});

test("a convert may ask for an agent: without a workflow it says why, and no body is a plain convert", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "agents", name: "Agents" }] }, async () => {
    const target = { workspace: "agents" };
    const asked = await client.feedback.create({ description: "Start an agent on me" }, target);
    // No pickup workflow and no default: the change has no workflow to follow.
    const result = await client.feedback.convert(asked.id, { startAgent: true }, target);
    expect(result.entry.convertedTo).toBe(result.changeId);
    expect(await loggedKinds(result.changeId)).toEqual(["change.created", "feedback.converted"]);
    expect(result.agentStarted).toBe(false);
    expect(result.agentProblem).toStartWith("the change has no workflow for an agent to follow");

    // An older client posts no body at all. The server still hands the route a body stream, an
    // empty one (`toRequest` in apps/server/src/capabilities/serve.ts): built here the same way.
    const plain = await client.feedback.create({ description: "Just convert me" }, target);
    const response = await routeFetch(`/api/feedback/${plain.id}/convert?workspace=agents`, {
      method: "POST",
      body: new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }),
      duplex: "half",
    } as RequestInit);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { changeId: string; agentStarted?: boolean };
    expect(body.changeId).toBeString();
    expect(body.agentStarted).toBeUndefined();
  });
});

test("search and source filters: text anywhere in an entry, case ignored, and who wrote it", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "find", name: "Find" }] }, async () => {
    const target = { workspace: "find" };
    const byUser = await client.feedback.create({ description: "Sidebar flickers", tags: ["ui"] }, target);
    const byAgent = await client.feedback.create(
      { description: "Tests hang", source: "agent", details: "The SIDEBAR test times out" },
      target,
    );
    await client.feedback.create({ description: "Unrelated" }, target);

    expect((await client.feedback.list(target, { q: "sidebar" })).entries.map((e) => e.id)).toEqual([
      byAgent.id,
      byUser.id,
    ]);
    expect(
      (await client.feedback.list(target, { q: "sidebar", source: "user" })).entries.map((e) => e.id),
    ).toEqual([byUser.id]);
    expect((await client.feedback.list(target, { q: byUser.id })).entries.map((e) => e.id)).toEqual([
      byUser.id,
    ]);
    const bad = await routeFetch("/api/feedback?workspace=find&source=robot");
    expect(bad.status).toBe(400);
  });
});

test("merge: the target takes in the others' content and pickup, they become done and leave the queue", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "merge", name: "Merge" }] }, async () => {
    const target = { workspace: "merge" };
    const keep = await client.feedback.create(
      { description: "Search is slow", details: "Typing lags.", tags: ["search"] },
      target,
    );
    const dup = await client.feedback.create(
      {
        description: "Search lags on big lists",
        details: "With 500 entries.",
        tags: ["perf", "search"],
        repositories: checkoutsOf([repo]),
      },
      target,
    );
    await client.feedback.uploadImage(
      dup.id,
      "shot.png",
      new Blob([await readFile(sampleImage)], { type: "image/png" }),
      target,
    );
    await client.feedback.update(dup.id, { pickup: { workflow: "feature" } }, target);
    await client.feedback.comment(dup.id, { text: "Seen twice" }, target);
    // The target already has an image of the same name: the copy is numbered.
    await client.feedback.uploadImage(
      keep.id,
      "shot.png",
      new Blob([await readFile(sampleImage)], { type: "image/png" }),
      target,
    );

    // Refusals: none to merge, itself, twice.
    await expect(client.feedback.merge(keep.id, [], target)).rejects.toMatchObject({ status: 400 });
    await expect(client.feedback.merge(keep.id, [keep.id], target)).rejects.toMatchObject({ status: 400 });
    await expect(client.feedback.merge(keep.id, [dup.id, dup.id], target)).rejects.toMatchObject({
      status: 400,
    });

    const result = await client.feedback.merge(keep.id, [dup.id], target);
    expect(result.merged).toEqual([dup.id]);
    const merged = result.entry;
    expect(merged.description).toBe("Search is slow");
    expect(merged.status).toBe("open");
    expect(merged.details).toBe(
      `Typing lags.\n\n### Merged from ${dup.id}\n\nSearch lags on big lists\n\nWith 500 entries.`,
    );
    expect(merged.tags).toEqual(["search", "perf"]);
    expect(merged.metadata.repositories).toEqual(checkoutsOf([repo]));
    expect(merged.pickup).toEqual({ workflow: "feature" });
    expect(merged.images).toEqual(["shot.png", "shot-1.png"]);
    expect(merged.comments!.map((c) => c.text)).toEqual(["Seen twice"]);
    const dir = await runEffect(feedbackDirectory("merge"));
    expect(existsSync(join(dir, keep.id, "shot-1.png"))).toBe(true);

    const source = await client.feedback.get(dup.id, target);
    expect(source.status).toBe("done");
    expect(source.mergedInto).toBe(keep.id);
    expect(source.pickup).toBeUndefined();
    // Its own images stay with it.
    expect(existsSync(join(dir, dup.id, "shot.png"))).toBe(true);

    // A merged entry takes part in no further merge, conversion or pickup.
    await expect(client.feedback.merge(keep.id, [dup.id], target)).rejects.toMatchObject({ status: 400 });
    const another = await client.feedback.create({ description: "Another" }, target);
    await expect(client.feedback.merge(dup.id, [another.id], target)).rejects.toMatchObject({ status: 400 });
    await expect(client.feedback.convert(dup.id, {}, target)).rejects.toMatchObject({ status: 409 });
    await expect(
      client.feedback.update(dup.id, { pickup: { workflow: "feature" } }, target),
    ).rejects.toMatchObject({ status: 400 });

    // A converted entry is refused as a target or a source.
    const converted = await client.feedback.convert(another.id, {}, target);
    expect(converted.entry.convertedTo).toBeDefined();
    await expect(client.feedback.merge(keep.id, [another.id], target)).rejects.toMatchObject({ status: 400 });
  });
});

test("CLI/MCP comment, merge and search operations", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "ops", name: "Ops" }] }, async () => {
    const change = await runEffect(createChange({ id: "PROJ-OPS", workspace: "ops", state: "Ideation" }));
    const ctx: OperationContext = {
      client,
      role: { role: "change", changeId: change.id },
      env: {},
      cwd: tmp,
      rediscover: async () => {},
      surface: MCP_SURFACE,
    };
    const a = await client.feedback.create({ description: "Crash on start" }, { workspace: "ops" });
    const b = await client.feedback.create({ description: "Crashes when starting" }, { workspace: "ops" });

    const commentOp = operationNamed("feedback.comment");
    const commented = await perform(
      commentOp,
      ctx,
      prepare(commentOp, { id: a.id, text: "Same as the other" }, MCP_SURFACE),
    );
    expect((commented.value as FeedbackEntryDto).comments!.map((c) => [c.source, c.text])).toEqual([
      ["agent", "Same as the other"],
    ]);

    const listOp = operationNamed("feedback.list");
    const listed = await perform(listOp, ctx, prepare(listOp, { search: "crash" }, MCP_SURFACE));
    expect((listed.value as FeedbackEntryDto[]).map((e) => e.id).sort()).toEqual([a.id, b.id].sort());

    const mergeOp = operationNamed("feedback.merge");
    expect(() => prepare(mergeOp, { id: a.id, sources: [] }, MCP_SURFACE)).toThrow();
    const merged = await perform(mergeOp, ctx, prepare(mergeOp, { id: a.id, sources: [b.id] }, MCP_SURFACE));
    expect(merged.human).toBe(`merged ${b.id} into ${a.id}`);

    const getOp = operationNamed("feedback.get");
    const shown = await perform(getOp, ctx, prepare(getOp, { id: b.id }, MCP_SURFACE));
    expect(shown.human).toContain(`merged into: ${a.id}`);
    const shownTarget = await perform(getOp, ctx, prepare(getOp, { id: a.id }, MCP_SURFACE));
    expect(shownTarget.human).toContain("comments:");
    expect(shownTarget.human).toContain("Same as the other");
  });
});
