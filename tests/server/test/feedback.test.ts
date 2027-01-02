/** Feedback: ideas and issues of a project, one file each, until one becomes a change. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { git, remoteOf, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-feedback", {
  config: {
    workspaces: [
      { id: "alpha", name: "Alpha" },
      { id: "beta", name: "Beta" },
      { id: "gamma", name: "Gamma" },
      { id: "bare", name: "Without projects" },
    ],
  },
});
const { api } = corvi;

/** Make a project, and answer its id. */
const project = async (workspace: string, title: string, repositories: string[] = []): Promise<string> => {
  const made = await api.post(`/api/projects?workspace=${workspace}`, { title, repositories });
  expect(made.status).toBe(201);
  return made.body.id as string;
};
beforeAll(async () => {
  for (const workspace of ["alpha", "beta"]) await project(workspace, "Main");
});

const folder = (workspace = "alpha"): string => join(corvi.root(), "workspaces-data", workspace, "feedback");
const stored = (id: string, workspace = "alpha"): Promise<any> =>
  // eslint-disable-line @typescript-eslint/no-explicit-any
  corvi.json("workspaces-data", workspace, "feedback", `${id}.json`);

/** Add an entry, to the project "main" unless it says another, and answer it as the server does. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const add = async (body: object, query = ""): Promise<any> => {
  const made = await api.post(`/api/feedback${query}`, { project: "main", ...body });
  expect(made.status).toBe(201);
  return made.body;
};

const ids = async (query = ""): Promise<string[]> =>
  (await api.get(`/api/feedback${query}`)).body.entries.map((entry: { id: string }) => entry.id);

test("a new entry is one readable file in its workspace, and answered as it is stored", async () => {
  const stream = await corvi.events();
  const before = stream.received.length;
  const entry = await add({ description: "  First idea ", tags: ["ui", " ui ", ""] });
  expect(entry.id).toMatch(/^\d{8}-\d{6}-[a-z0-9]{4}$/);
  expect(entry).toMatchObject({
    kind: "idea",
    status: "open",
    source: "user",
    description: "First idea",
    tags: ["ui"],
    images: [],
    comments: [],
    project: "main",
    metadata: { workspace: "alpha", repositories: [] },
  });
  expect(entry.metadata.machine).toBeTruthy();
  expect(entry.updatedAt).toBe(entry.createdAt);
  expect(await corvi.file("workspaces-data", "alpha", "feedback", `${entry.id}.json`)).toBe(
    `${JSON.stringify(entry, null, 2)}\n`,
  );
  expect((await api.get(`/api/feedback/${entry.id}`)).body).toEqual(entry);
  await stream.next(({ event }) => event === "feedback", before);

  const fromAgent = await add({ description: "It fails", source: "agent" });
  expect(fromAgent.kind).toBe("issue");
});

test("a workspace has its own entries, newest first", async () => {
  const one = await add({ description: "one" }, "?workspace=beta");
  const two = await add({ description: "two" }, "?workspace=beta");
  const three = await add({ description: "three" }, "?workspace=beta");
  expect(await ids("?workspace=beta")).toEqual([three.id, two.id, one.id]);
  expect(await ids()).not.toContain(one.id);
  expect((await api.get(`/api/feedback/${one.id}`)).status).toBe(404);
  expect((await api.get(`/api/feedback/${one.id}?workspace=beta`)).status).toBe(200);
});

test("the list is filtered by status, kind, source, tag and text", async () => {
  const slow = await add({
    description: "Typing lags",
    kind: "issue",
    source: "agent",
    details: "On the Second screen",
    tags: ["speed"],
  });
  const dark = await add({ description: "Darker colours", tags: ["look"] });
  const only = async (query: string): Promise<string[]> =>
    (await ids(`?${query}`)).filter((id) => [slow.id, dark.id].includes(id));
  expect(await only("kind=issue")).toEqual([slow.id]);
  expect(await only("source=user")).toEqual([dark.id]);
  expect(await only("tag=look")).toEqual([dark.id]);
  expect(await only("q=second")).toEqual([slow.id]);
  await api.patch(`/api/feedback/${dark.id}`, { status: "done" });
  expect(await only("status=done")).toEqual([dark.id]);
  expect(await only("status=open&kind=issue")).toEqual([slow.id]);
  for (const wrong of ["status=later", "kind=wish", "source=nobody"])
    expect((await api.get(`/api/feedback?${wrong}`)).status).toBe(400);
});

test("finished entries are left out when a client asks for that, and it is told how many", async () => {
  const list = async (query: string): Promise<{ ids: string[]; leftOut?: number }> => {
    const { entries, leftOut } = (await api.get(`/api/feedback?workspace=beta${query}`)).body;
    return { ids: entries.map(({ id }: { id: string }) => id).sort(), leftOut };
  };
  const before = await list("&finished=0");
  const made: string[] = [];
  for (const [description, tag] of [
    ["Stays", "left"],
    ["Done", "left"],
    ["Dismissed", "left"],
    ["Other", "else"],
  ])
    made.push((await add({ description, tags: [tag] }, "?workspace=beta")).id);
  const [stays, done, dismissed, other] = made as [string, string, string, string];
  const mark = (id: string, status: string): Promise<Answer> =>
    api.patch(`/api/feedback/${id}?workspace=beta`, { status });
  await mark(done, "done");
  await mark(dismissed, "dismissed");
  await mark(other, "done");
  expect(await list("&finished=0")).toEqual({
    ids: [...before.ids, stays].sort(),
    leftOut: before.leftOut! + 3,
  });
  // Those that do not fit the rest of the question are not among the ones it left out.
  expect(await list("&finished=0&tag=left")).toEqual({ ids: [stays], leftOut: 2 });
  expect(await list("&finished=0&q=dismissed")).toEqual({ ids: [], leftOut: 1 });
  const all = await list("");
  expect(all.ids).toEqual(expect.arrayContaining(made));
  expect(all.leftOut).toBeUndefined();
  await mark(done, "open");
  expect(await list("&finished=0&tag=left")).toEqual({ ids: [stays, done].sort(), leftOut: 1 });
});

test("what no entry can be made of is refused, and nothing is stored", async () => {
  const before = await readdir(folder());
  for (const body of [
    {},
    { description: "   " },
    { description: "x", kind: "wish" },
    { description: "x", imagePaths: ["not/absolute.png"] },
    { description: "x", imagePaths: [join(corvi.root(), "nothing.png")] },
    { description: "x", repositories: [{ path: "" }] },
    { description: "x", project: "nothing" },
  ])
    expect((await api.post("/api/feedback", { project: "main", ...body })).status).toBe(400);
  expect((await api.post("/api/feedback", { description: "x", change: "NOPE" })).status).toBe(404);
  expect(await readdir(folder())).toEqual(before);
});

test("an entry made from a change takes the change's workspace and repositories", async () => {
  const path = await repository(corvi.root(), "from-change");
  const spec = { path, location: "new", branch: { kind: "change" } };
  const change = { id: "FB-1", title: "One", workspace: "beta", checkouts: [spec] };
  expect((await api.post("/api/changes", change)).status).toBe(201);
  const entry = await add({ description: "Seen here", change: "FB-1", source: "agent" });
  expect(entry.metadata).toMatchObject({ workspace: "beta", changeId: "FB-1", repositories: [spec] });
  expect(await ids("?change=FB-1")).toContain(entry.id);
  // The same change, but said to be about no repository.
  const none = await add({ description: "In general", change: "FB-1", repositories: [] });
  expect(none.metadata.repositories).toEqual([]);
  expect((await api.get("/api/feedback?change=NOPE")).status).toBe(404);
});

test("a new entry is for the project it names, else its change's, else the only one with its repositories", async () => {
  const at = "?workspace=gamma";
  const [shop, tools, stray] = [
    await repositoryWithRemote(corvi.root(), "g-shop"),
    await repositoryWithRemote(corvi.root(), "g-tools"),
    await repository(corvi.root(), "g-stray"),
  ] as const;
  await project("gamma", "Shop", [shop]);
  await project("gamma", "Everything", [shop, tools]);
  await project("gamma", "Put away", [tools]);
  expect((await api.patch(`/api/projects/put-away${at}`, { archived: true })).status).toBe(200);
  const specs = (...paths: string[]): object[] =>
    paths.map((path) => ({ path, location: "new", branch: { kind: "change" } }));
  const change = { title: "One", workspace: "gamma", checkouts: specs(tools) };
  for (const more of [{ id: "G-IN", project: "shop" }, { id: "G-OUT" }])
    expect((await api.post("/api/changes", { ...change, ...more })).status).toBe(201);

  const made = (body: object): Promise<Answer> =>
    api.post(`/api/feedback${at}`, { description: "x", ...body });
  const projectOf = async (body: object): Promise<string> => (await made(body)).body.project;
  expect(await projectOf({ project: " shop ", change: "G-OUT" })).toBe("shop");
  // The project of the change, whatever its repositories are.
  expect(await projectOf({ change: "G-IN" })).toBe("shop");
  // That one is in none, and of the open projects only this one has its repository.
  expect(await projectOf({ change: "G-OUT" })).toBe("everything");
  expect(await projectOf({ repositories: specs(shop, tools) })).toBe("everything");
  // Two have it, none has it, and it says nothing.
  for (const repositories of [specs(shop), specs(stray), specs(tools, stray), []]) {
    const refused = await made({ repositories });
    expect(refused.status).toBe(400);
    // What an agent can name then.
    expect(refused.body.error).toContain("everything, shop");
  }
  expect((await made({ project: "put-away" })).status).toBe(400);
  expect((await api.post("/api/feedback?workspace=bare", { description: "x" })).status).toBe(400);

  // The list of one project, and never an empty one for a project that is not there.
  const listed = (await api.get(`/api/feedback${at}&project=shop`)).body.entries;
  expect(listed.map((entry: { project: string }) => entry.project)).toEqual(["shop", "shop"]);
  expect((await api.get(`/api/feedback${at}&project=nothing`)).status).toBe(404);
  expect((await api.get(`/api/feedback${at}&project=put-away`)).status).toBe(400);
});

test("an entry goes to another project, and not out of all of them", async () => {
  await project("alpha", "Second");
  const entry = await add({ description: "To be moved" });
  const edit = (patch: object): Promise<Answer> => api.patch(`/api/feedback/${entry.id}`, patch);
  expect((await edit({ project: "second" })).body.project).toBe("second");
  for (const wrong of ["", null, "nothing"]) expect((await edit({ project: wrong })).status).toBe(400);
  expect((await stored(entry.id)).project).toBe("second");
  // Merged, the target stays where it is.
  const other = await add({ description: "The same" });
  const merged = await api.post(`/api/feedback/${entry.id}/merge`, { sources: [other.id] });
  expect(merged.body.entry.project).toBe("second");

  // A project that was closed meanwhile takes no change, and the entry stays as it is.
  expect((await api.patch("/api/projects/second", { archived: true })).status).toBe(200);
  expect((await edit({ tags: ["kept"] })).body).toMatchObject({ project: "second", tags: ["kept"] });
  expect((await api.post(`/api/feedback/${entry.id}/convert`)).status).toBe(400);
  expect((await api.get(`/api/feedback/${entry.id}`)).body.status).toBe("open");
});

test("an edit changes what it names, and an empty value takes a field out", async () => {
  const entry = await add({ description: "Before", details: "Long story", tags: ["a"], kind: "issue" });
  const edited = await api.patch(`/api/feedback/${entry.id}`, { description: "After", tags: ["b", "b"] });
  expect(edited.status).toBe(200);
  const { updatedAt, ...rest } = edited.body;
  const { updatedAt: _, ...was } = entry;
  expect(rest).toEqual({ ...was, description: "After", tags: ["b"] });
  expect(updatedAt >= entry.updatedAt).toBe(true);
  const cleared = await api.patch(`/api/feedback/${entry.id}`, { details: null });
  expect(cleared.body).not.toHaveProperty("details");
  expect(await stored(entry.id)).toEqual(cleared.body);
  for (const wrong of [{ description: " " }, { status: "later" }, { note: { text: "why" } }])
    expect((await api.patch(`/api/feedback/${entry.id}`, wrong)).status).toBe(400);
  expect((await api.patch("/api/feedback/20260101-000000-aaaa", { kind: "idea" })).status).toBe(404);
});

test("a file edited or written by hand is what the server reads next", async () => {
  const entry = await add({ description: "Mine" });
  const file = `workspaces-data/alpha/feedback/${entry.id}.json`;
  await corvi.write(file, { ...entry, description: "Changed by hand" });
  expect((await api.get(`/api/feedback/${entry.id}`)).body.description).toBe("Changed by hand");
  // Entries from before comments existed have no such field.
  const { comments: _, ...old } = { ...entry, id: "20200102-030405-abcd" };
  await corvi.write("workspaces-data/alpha/feedback/20200102-030405-abcd.json", old);
  await corvi.write("workspaces-data/alpha/feedback/20200102-030405-dddd.json", "{ not json");
  await corvi.write("workspaces-data/alpha/feedback/notes.json", old);
  const listed = await ids();
  expect(listed).toContain("20200102-030405-abcd");
  expect(listed).not.toContain("20200102-030405-dddd");
  const said = await api.post("/api/feedback/20200102-030405-abcd/comments", { text: "Still true" });
  expect(said.status).toBe(201);
  expect(said.body.comments).toHaveLength(1);
  // One that does not read is not gone, and is not written over.
  expect((await api.get("/api/feedback/20200102-030405-dddd")).status).toBe(500);
  expect((await api.patch("/api/feedback/20200102-030405-dddd", { kind: "idea" })).status).toBe(500);
  expect(await corvi.file("workspaces-data/alpha/feedback/20200102-030405-dddd.json")).toBe("{ not json");
  await rm(join(folder(), "20200102-030405-dddd.json"));
});

test("an id is only ever a name in the folder", async () => {
  await corvi.write("workspaces-data/alpha/secret.json", { description: "no" });
  for (const id of ["..%2Fsecret", "secret", "nothing", "20260101-000000-aaaa"]) {
    expect((await api.get(`/api/feedback/${id}`)).status).toBe(404);
    expect((await api.delete(`/api/feedback/${id}`)).status).toBe(404);
  }
  expect(existsSync(join(corvi.root(), "workspaces-data/alpha/secret.json"))).toBe(true);
});

test("comments are added and taken away, and a status can come with a word", async () => {
  const { id } = await add({ description: "Talk about it" });
  const one = await api.post(`/api/feedback/${id}/comments`, { text: " First " });
  expect(one.status).toBe(201);
  expect(one.body.comments).toMatchObject([{ source: "user", text: "First" }]);
  const two = await api.post(`/api/feedback/${id}/comments`, { text: "Second", source: "agent" });
  const [first, second] = two.body.comments;
  expect(second).toMatchObject({ source: "agent", text: "Second" });
  expect(second.id).not.toBe(first.id);
  expect((await api.post(`/api/feedback/${id}/comments`, { text: " " })).status).toBe(400);
  const without = await api.delete(`/api/feedback/${id}/comments/${first.id}`);
  expect(without.body.comments).toEqual([second]);
  expect((await api.delete(`/api/feedback/${id}/comments/${first.id}`)).status).toBe(404);
  const done = await api.patch(`/api/feedback/${id}`, { status: "done", note: { text: "Fixed it" } });
  expect(done.body.status).toBe("done");
  expect(done.body.comments[1]).toMatchObject({ text: "Fixed it", status: "done" });
  expect((await stored(id)).comments).toEqual(done.body.comments);
});

test("comments made at the same moment are all kept", async () => {
  const { id } = await add({ description: "Busy" });
  const texts = Array.from({ length: 8 }, (_, at) => `comment ${at}`);
  await Promise.all(texts.map((text) => api.post(`/api/feedback/${id}/comments`, { text })));
  const { comments } = (await api.get(`/api/feedback/${id}`)).body;
  expect(comments.map((comment: { text: string }) => comment.text).sort()).toEqual(texts);
  expect(new Set(comments.map((comment: { id: string }) => comment.id)).size).toBe(texts.length);
});

test("an image is kept beside its entry, under a name that was free", async () => {
  const { id } = await add({ description: "Look" });
  const send = (name: string, bytes: string): ReturnType<typeof api.post> =>
    api.post(`/api/feedback/${id}/images?name=${encodeURIComponent(name)}`, bytes);
  const first = await send("shot.png", "one");
  expect(first.status).toBe(201);
  expect(first.body.images).toEqual(["shot.png"]);
  expect((await send("shot.png", "two")).body.images).toEqual(["shot.png", "shot-1.png"]);
  // A path is only its last part.
  expect((await send("../../out.png", "three")).body.images).toEqual(["shot.png", "shot-1.png", "out.png"]);
  expect((await readdir(join(folder(), id))).sort()).toEqual(["out.png", "shot-1.png", "shot.png"]);
  expect((await send("empty.png", "")).status).toBe(400);

  const image = await api.get(`/api/feedback/${id}/images/shot-1.png`);
  expect([image.status, image.text]).toEqual([200, "two"]);
  expect(image.headers.get("content-type")).toBe("image/png");
  // An image is anyone's file: it is shown, never run.
  expect(image.headers.get("x-content-type-options")).toBe("nosniff");
  expect(image.headers.get("content-security-policy")).toContain("default-src 'none'");
  await writeFile(join(folder(), id, "unlisted.png"), "x");
  expect((await api.get(`/api/feedback/${id}/images/unlisted.png`)).status).toBe(404);

  const without = await api.delete(`/api/feedback/${id}/images/shot-1.png`);
  expect(without.body.images).toEqual(["shot.png", "out.png"]);
  expect(existsSync(join(folder(), id, "shot-1.png"))).toBe(false);
  expect((await api.delete(`/api/feedback/${id}/images/shot-1.png`)).status).toBe(404);
});

test("images are copied from files on this machine", async () => {
  await mkdir(join(corvi.root(), "shots"), { recursive: true });
  const path = join(corvi.root(), "shots", "screen.png");
  await writeFile(path, "pixels");
  const entry = await add({ description: "With a picture", imagePaths: [path] });
  expect(entry.images).toEqual(["screen.png"]);
  expect(await Bun.file(join(folder(), entry.id, "screen.png")).text()).toBe("pixels");
  expect(existsSync(path)).toBe(true);
});

test("a merge gathers the others into one entry and leaves each pointing to it", async () => {
  const path = await repository(corvi.root(), "merged");
  const target = await add({ description: "Slow", details: "Typing lags.", tags: ["speed"] });
  const source = await add({
    description: "Also slow",
    details: "In the list.",
    tags: ["list", "speed"],
    repositories: [{ path, location: "new", branch: { kind: "change" } }],
  });
  for (const { id } of [target, source]) await api.post(`/api/feedback/${id}/images?name=shot.png`, id);
  const early = (await api.post(`/api/feedback/${source.id}/comments`, { text: "Me too" })).body;
  // Two of the same millisecond have no order.
  const said = Date.parse(early.comments[0].createdAt);
  await waitFor("the clock to move on", () => Promise.resolve(Date.now() > said));
  await api.post(`/api/feedback/${target.id}/comments`, { text: "Later" });

  const merged = await api.post(`/api/feedback/${target.id}/merge`, { sources: [source.id] });
  expect(merged.status).toBe(200);
  const { entry } = merged.body;
  expect(entry).toMatchObject({
    id: target.id,
    status: "open",
    details: `Typing lags.\n\n### Merged from ${source.id}\n\nAlso slow\n\nIn the list.`,
    tags: ["speed", "list"],
    images: ["shot.png", "shot-1.png"],
    metadata: { repositories: [{ path }] },
  });
  expect(entry.comments.map((comment: { text: string }) => comment.text)).toEqual(["Me too", "Later"]);
  expect((await api.get(`/api/feedback/${target.id}/images/shot-1.png`)).text).toBe(source.id);
  const left = (await api.get(`/api/feedback/${source.id}`)).body;
  expect(left).toMatchObject({ status: "done", mergedInto: target.id, images: ["shot.png"] });
  expect(merged.body.merged).toEqual([source.id]);

  const other = await add({ description: "Other" });
  const refuse = async (into: string, sources: string[], status = 400): Promise<void> => {
    expect((await api.post(`/api/feedback/${into}/merge`, { sources })).status).toBe(status);
  };
  await refuse(other.id, []);
  await refuse(other.id, [other.id]);
  await refuse(other.id, [target.id, target.id]);
  await refuse(other.id, [source.id]);
  await refuse(source.id, [other.id]);
  await refuse(other.id, ["20260101-000000-aaaa"], 404);
  expect((await api.get(`/api/feedback/${other.id}`)).body).toEqual(other);
});

test("an entry becomes a change whose plan says all that the entry said", async () => {
  const path = await repository(corvi.root(), "convert");
  const entry = await add({
    description: "Darker colours\nFor the evening.",
    details: "See the picture.",
    kind: "idea",
    repositories: [{ path, location: "new", branch: { kind: "change" } }],
  });
  await api.post(`/api/feedback/${entry.id}/images?name=night.png`, "pixels");
  await api.post(`/api/feedback/${entry.id}/comments`, { text: "Yes please" });
  const converted = await api.post(`/api/feedback/${entry.id}/convert`);
  expect(converted.status).toBe(201);
  const { changeId } = converted.body;
  expect(changeId).toBe("darker-colours");
  expect(converted.body.entry).toMatchObject({ status: "done", convertedTo: changeId });
  expect((await stored(entry.id)).convertedTo).toBe(changeId);

  const change = (await api.get(`/api/changes/${changeId}`)).body;
  expect(change).toMatchObject({ title: "Darker colours", project: "main" });
  const plan = await corvi.file("changes", changeId, "PLAN.md");
  expect(plan).toStartWith("# Darker colours\n");
  for (const part of [
    "For the evening.",
    "## Details",
    "See the picture.",
    "## Comments",
    "Yes please",
    "- Project: main",
    "## Images",
    "![night.png](feedback-images/night.png)",
  ])
    expect(plan).toContain(part);
  expect(await corvi.file("changes", changeId, "feedback-images", "night.png")).toBe("pixels");
  expect(existsSync(join(corvi.root(), "changes", changeId, "convert", ".git"))).toBe(true);

  // Two clones of one repository, as merged entries can name, are one checkout.
  const shop = await repositoryWithRemote(corvi.root(), "twice");
  const second = join(corvi.root(), "repositories", "other", "twice");
  await git(corvi.root(), "clone", "--quiet", remoteOf(corvi.root(), "twice"), second);
  const twice = await add({
    description: "Twice",
    repositories: [shop, second].map((it) => ({ path: it, location: "new", branch: { kind: "change" } })),
  });
  const once = await api.post(`/api/feedback/${twice.id}/convert`);
  expect(once.status).toBe(201);
  const { checkouts } = (await api.get(`/api/changes/${once.body.changeId}`)).body;
  expect(checkouts.map((it: { path: string }) => it.path)).toEqual([shop]);

  // A converted entry is finished: not converted again, and not merged either.
  expect((await api.post(`/api/feedback/${entry.id}/convert`)).status).toBe(409);
  const other = await add({ description: "Darker colours" });
  expect((await api.post(`/api/feedback/${other.id}/merge`, { sources: [entry.id] })).status).toBe(400);
  // The same title again gets a name of its own.
  expect((await api.post(`/api/feedback/${other.id}/convert`)).body.changeId).toBe("darker-colours-2");
  const kinds = async (): Promise<string[]> =>
    (await api.get("/api/event-log?kind=feedback.converted&limit=5")).body.events.map(
      (event: { kind: string }) => event.kind,
    );
  await until(async () => (await kinds()).length, 3);
}, 60_000);

test("an entry asked to be converted twice at once becomes one change", async () => {
  const { id } = await add({ description: "Only once" });
  const answers = await Promise.all([1, 2, 3].map(() => api.post(`/api/feedback/${id}/convert`)));
  expect(answers.map(({ status }) => status).sort()).toEqual([201, 409, 409]);
  const changes = (await api.get("/api/changes")).body;
  expect(changes.filter(({ title }: { title: string }) => title === "Only once")).toHaveLength(1);
});

test("a conversion that fails leaves no change, and the entry can be converted later", async () => {
  const { id } = await add({ description: "Lost picture" });
  await api.post(`/api/feedback/${id}/images?name=lost.png`, "pixels");
  await rm(join(folder(), id, "lost.png"));
  expect((await api.post(`/api/feedback/${id}/convert`)).status).toBe(500);
  expect((await api.get("/api/changes/lost-picture")).status).toBe(404);
  expect((await api.get(`/api/feedback/${id}`)).body).toMatchObject({ status: "open" });
  await writeFile(join(folder(), id, "lost.png"), "found");
  expect((await api.post(`/api/feedback/${id}/convert`)).body.changeId).toBe("lost-picture");
});

test("an entry marked for pickup needs a workflow and a repository, and its change follows that workflow", async () => {
  const path = await repository(corvi.root(), "pickup");
  const { id } = await add({ description: "Pick me up" });
  const mark = (body: object): ReturnType<typeof api.patch> => api.patch(`/api/feedback/${id}`, body);
  expect((await mark({ pickup: { workflow: "feature" } })).status).toBe(400);
  const metadata = { repositories: [{ path, location: "new", branch: { kind: "change" } }] };
  expect((await mark({ metadata, pickup: { workflow: " " } })).status).toBe(400);
  const marked = await mark({ metadata, pickup: { workflow: "feature" } });
  expect(marked.status).toBe(200);
  expect(marked.body.pickup).toMatchObject({ workflow: "feature" });
  // The last repository cannot go while it is marked.
  expect((await mark({ metadata: { repositories: [] } })).status).toBe(400);
  expect((await mark({ pickup: null })).body).not.toHaveProperty("pickup");
  await mark({ pickup: { workflow: "feature" } });
  const { changeId, entry } = (await api.post(`/api/feedback/${id}/convert`)).body;
  expect(entry).not.toHaveProperty("pickup");
  expect((await api.get(`/api/changes/${changeId}/workflow`)).body.workflow).toMatchObject({
    template: expect.stringContaining("feature"),
    current: "plan",
  });
});

test("a script that is the first step of its workflow waits for what sets the change up", async () => {
  const script = (name: string, more: string, text: string): Promise<string> =>
    corvi.write(
      `workspaces/alpha/${name}.script.md`,
      `---\nlabel: ${name}\ntarget: new\n${more}---\n${text}\n`,
    );
  await script("prepare", "onCreate: true\n", "sleep 1; touch ready");
  await script("look", "", "test -e ready");
  await corvi.write(
    "workspaces/alpha/looked.workflow.yaml",
    "label: Looked\nsteps:\n  - { id: look, label: Look, script: look }\n  - { id: after, label: After }\nedges:\n  - { from: look, to: after }\n",
  );
  const path = await repository(corvi.root(), "prepared");
  const metadata = { repositories: [{ path, location: "new", branch: { kind: "change" } }] };
  const { id } = await add({ description: "Prepare me" });
  const marked = await api.patch(`/api/feedback/${id}`, { metadata, pickup: { workflow: "looked" } });
  expect(marked.status).toBe(200);
  const { changeId } = (await api.post(`/api/feedback/${id}/convert`)).body;
  const at = async (): Promise<string> => {
    const { current, status } = (await api.get(`/api/changes/${changeId}/workflow`)).body.workflow;
    return `${current} ${status}`;
  };
  await waitFor("the script", async () => (await at()) !== "look running");
  expect(await at()).toBe("after running");
  await rm(join(corvi.root(), "workspaces/alpha/prepare.script.md"));
}, 60_000);

test("an agent asked for on a change without a workflow is not started, and the answer says why", async () => {
  const { id } = await add({ description: "No steps" });
  const { body, status } = await api.post(`/api/feedback/${id}/convert`, { startAgent: true });
  expect(status).toBe(201);
  expect(body).toMatchObject({ changeId: "no-steps", agentStarted: false });
  expect(body.agentProblem).toContain("no workflow");
});

/** A change that was made of an entry, with one repository. */
const begun = async (description: string, more: object = {}): Promise<{ id: string; changeId: string }> => {
  const name = description.toLowerCase().replaceAll(" ", "-");
  const path = await repositoryWithRemote(corvi.root(), `repo-${name}`);
  const repositories = [{ path, location: "new", branch: { kind: "change" } }];
  const { id } = await add({ description, repositories, ...more });
  const made = await api.post(`/api/feedback/${id}/convert`);
  expect([made.status, made.body.changeId]).toEqual([201, name]);
  return { id, changeId: name };
};

test("the feedback of an inactive change is listed as open, until the change is activated", async () => {
  const { id, changeId } = await begun("Back and forth");
  const at = `/api/changes/${changeId}`;
  const worktree = join(corvi.root(), "changes", changeId, `repo-${changeId}`);
  const entry = async (): Promise<Answer["body"]> => (await api.get(`/api/feedback/${id}`)).body;
  const workflow = async (): Promise<Answer["body"]> => (await api.get(`${at}/workflow`)).body.workflow;
  const isListed = async (query: string): Promise<boolean> =>
    (await api.get(`/api/feedback?workspace=alpha&${query}`)).body.entries.some(
      (one: { id: string }) => one.id === id,
    );
  const lists = (): Promise<boolean[]> =>
    Promise.all([isListed("finished=0"), isListed("status=open"), isListed("status=done")]);
  await api.post(`${at}/workflow/attach`, { template: "feature" });
  const moved = { operation: { op: "done" }, by: "user" };
  expect((await api.post(`${at}/workflow/operations`, moved)).status).toBe(200);
  const step = (await workflow()).current;
  await writeFile(join(worktree, "done.txt"), "committed\n");
  await git(worktree, "add", ".");
  await git(worktree, "commit", "--quiet", "-m", "begun");
  await writeFile(join(worktree, "open.txt"), "not committed\n");
  expect((await entry()).became).toEqual({ id: changeId, title: "Back and forth", state: "active" });
  expect(await lists()).toEqual([false, false, true]);

  // A commit that was never pushed is on its branch, so nothing is asked.
  const made = await api.post(`${at}/deactivate`, {});
  expect([made.status, made.body.change?.state]).toEqual([200, "Inactive"]);
  expect(existsSync(worktree)).toBe(false);
  expect(await entry()).toMatchObject({
    status: "done",
    convertedTo: changeId,
    became: { state: "inactive" },
  });
  expect(await lists()).toEqual([true, true, false]);
  const plan = "# Back and forth\n\nRefined meanwhile.\n";
  expect((await api.put(`${at}/plan`, { text: plan })).status).toBe(200);
  const refused = await api.post(`/api/feedback/${id}/convert`);
  expect([refused.status, refused.body.error]).toEqual([
    409,
    expect.stringContaining("activate that instead"),
  ]);

  // Nothing runs in it, by whatever way somebody tries.
  const tries: Array<[string, object]> = [
    [`${at}/workflow/operations`, moved],
    [`${at}/harness-window`, { harnessProfile: "claude" }],
    [`${at}/scripts`, { key: "anything" }],
    [`${at}/prompts`, { key: "anything" }],
    [`${at}/terminal/windows`, { action: "new" }],
    [`${at}/start`, {}],
    [`${at}/subagents`, { profile: "claude", prompt: "Look" }],
    [`${at}/subagents/there/open`, {}],
    [`${at}/subagents/there/messages`, { text: "Look", from: "user" }],
    [`/api/ext/review/changes/${changeId}/commit`, { message: "x", files: {} }],
    [`/api/ext/review/changes/${changeId}/push`, {}],
    [`${at}/complete`, { force: true }],
    [`${at}/reopen`, {}],
  ];
  for (const [path, body] of tries) {
    const answer = await api.post(path, body);
    expect([path, answer.status >= 400, answer.body.error]).toEqual([
      path,
      true,
      expect.stringContaining("inactive"),
    ]);
  }

  const back = await api.post(`${at}/activate`, {});
  expect([back.status, back.body.change?.state]).toEqual([200, undefined]);
  expect(await corvi.file("changes", changeId, "PLAN.md")).toBe(plan);
  expect(await Bun.file(join(worktree, "open.txt")).text()).toBe("not committed\n");
  expect(await git(worktree, "log", "-1", "--format=%s")).toBe("begun");
  expect((await workflow()).current).toBe(step);
  expect(await lists()).toEqual([false, false, true]);
}, 90_000);

test("a change says what feedback it came from, also what was merged, and dismissed feedback stays away", async () => {
  const first = await add({ description: "Merged first" });
  const second = await add({ description: "Merged second" });
  expect((await api.post(`/api/feedback/${second.id}/merge`, { sources: [first.id] })).status).toBe(200);
  const { id, changeId } = await begun("Came from three");
  expect((await api.get(`/api/changes/${changeId}`)).body.feedback).toEqual([
    { id, description: "Came from three" },
  ]);
  const third = await add({ description: "Becomes it" });
  await api.post(`/api/feedback/${third.id}/merge`, { sources: [second.id] });
  const made = (await api.post(`/api/feedback/${third.id}/convert`)).body.changeId;
  expect((await api.get(`/api/changes/${made}`)).body.feedback).toEqual([
    { id: third.id, description: "Becomes it" },
    { id: second.id, description: "Merged second", mergedInto: third.id },
    { id: first.id, description: "Merged first", mergedInto: second.id },
  ]);

  expect((await api.post(`/api/changes/${changeId}/deactivate`, {})).status).toBe(200);
  await api.patch(`/api/feedback/${id}`, { status: "dismissed" });
  const open = (await api.get("/api/feedback?workspace=alpha&finished=0")).body.entries;
  expect(open.map((one: { id: string }) => one.id)).not.toContain(id);
  expect((await api.get(`/api/changes/${changeId}`)).body.state).toBe("Inactive");
});

test("what waits for an inactive change waits on, and its questions count nowhere but in the change", async () => {
  const { changeId } = await begun("Waited for");
  const waiter = await add({ description: "Waits", waitsFor: [changeId] });
  const options = [
    { label: "A", description: "", recommended: true },
    { label: "B", description: "" },
  ];
  const question = { question: "Which one?", header: "One", options };
  expect((await api.post(`/api/changes/${changeId}/questions`, { questions: [question] })).status).toBe(201);
  const asking = async (): Promise<string[]> =>
    (await api.get("/api/questions?workspace=*")).body.changes.map(({ id }: { id: string }) => id);
  expect(await asking()).toContain(changeId);
  await api.post(`/api/changes/${changeId}/deactivate`, {});
  expect((await api.get(`/api/feedback/${waiter.id}`)).body.waits).toMatchObject([
    { state: "waiting", why: "is inactive" },
  ]);
  expect(await asking()).not.toContain(changeId);
  expect((await api.get(`/api/changes/${changeId}/questions`)).body.questions).toHaveLength(1);
  await api.post(`/api/changes/${changeId}/activate`, {});
  expect(await asking()).toContain(changeId);
});

test("a deleted entry is gone with its images", async () => {
  const stream = await corvi.events();
  const { id } = await add({ description: "Never mind" });
  await api.post(`/api/feedback/${id}/images?name=a.png`, "x");
  const before = stream.received.length;
  const gone = await api.delete(`/api/feedback/${id}`);
  expect([gone.status, gone.body]).toEqual([200, { deleted: id }]);
  expect(await readdir(folder())).not.toContain(`${id}.json`);
  expect(existsSync(join(folder(), id))).toBe(false);
  await stream.next(({ event }) => event === "feedback", before);
  expect((await api.delete(`/api/feedback/${id}`)).status).toBe(404);
});

test("an entry of before they had a project can still be edited, and becomes a change in none", async () => {
  const path = await repository(corvi.root(), "older");
  const { project: _, ...old } = await add({
    description: "From before",
    repositories: [{ path, location: "new", branch: { kind: "change" } }],
  });
  await corvi.write(`workspaces-data/alpha/feedback/${old.id}.json`, old);
  const edit = (patch: object): Promise<Answer> => api.patch(`/api/feedback/${old.id}`, patch);
  expect((await edit({ status: "dismissed" })).body).not.toHaveProperty("project");
  expect((await edit({ status: "open", pickup: { workflow: "feature" } })).status).toBe(400);
  const { changeId } = (await api.post(`/api/feedback/${old.id}/convert`)).body;
  expect((await api.get(`/api/changes/${changeId}`)).body).not.toHaveProperty("project");
});

test("an entry says how all that it waits for stands, whatever happens to that", async () => {
  const first = await add({ description: "First" });
  const second = await add({ description: "Second", waitsFor: [first.id] });
  expect(second.waitsFor).toEqual([first.id]);
  const waits = async (): Promise<unknown> => (await api.get(`/api/feedback/${second.id}`)).body.waits;
  const open = { id: first.id, title: "First", state: "waiting", why: "is open", kind: "entry" };
  expect(second.waits).toEqual([open]);
  const edit = (id: string, patch: object): Promise<Answer> => api.patch(`/api/feedback/${id}`, patch);
  await edit(first.id, { status: "dismissed" });
  expect(await waits()).toMatchObject([{ state: "stuck", why: "was dismissed" }]);
  await edit(first.id, { status: "open" });
  expect(await waits()).toEqual([open]);

  // The change that is made of it counts from then on, also when it is cancelled and taken up again.
  const { changeId } = (await api.post(`/api/feedback/${first.id}/convert`)).body;
  expect(await waits()).toMatchObject([
    { state: "waiting", why: expect.stringContaining(changeId), leadsTo: [changeId] },
  ]);
  expect((await api.post(`/api/changes/${changeId}/cancel`, { force: true })).status).toBe(200);
  expect(await waits()).toMatchObject([{ state: "stuck", why: expect.stringContaining("was cancelled") }]);
  expect((await api.post(`/api/changes/${changeId}/reopen`)).status).toBe(200);
  expect(await waits()).toMatchObject([{ state: "waiting" }]);
  expect((await api.post(`/api/changes/${changeId}/complete`, { force: true })).status).toBe(200);
  expect(await waits()).toMatchObject([{ state: "finished", why: expect.stringContaining("is completed") }]);

  expect((await api.delete(`/api/feedback/${first.id}`)).status).toBe(200);
  expect(await waits()).toEqual([{ id: first.id, state: "stuck", why: "is gone" }]);
  // In the list too, and only the ids are kept.
  const listed = (await api.get("/api/feedback")).body.entries.find(
    ({ id }: { id: string }) => id === second.id,
  );
  expect(listed.waits).toMatchObject([{ state: "stuck" }]);
  const cleared = (await edit(second.id, { waitsFor: [] })).body;
  expect(cleared).not.toHaveProperty("waitsFor");
  expect(cleared).not.toHaveProperty("waits");
});

test("a wait for nothing, for itself or in a circle is refused, and a merge takes waits along", async () => {
  const made: string[] = [];
  for (const description of ["One", "Two", "Three"]) made.push((await add({ description })).id);
  const [one, two, three] = made as [string, string, string];
  const wait = async (id: string, ...waitsFor: string[]): Promise<number> =>
    (await api.patch(`/api/feedback/${id}`, { waitsFor })).status;
  expect(
    (await api.post("/api/feedback", { description: "x", project: "main", waitsFor: ["nothing"] })).status,
  ).toBe(400);
  expect(await wait(one, "nothing")).toBe(400);
  expect(await wait(one, one)).toBe(400);
  expect(await wait(one, two)).toBe(200);
  expect(await wait(two, three)).toBe(200);
  expect(await wait(three, one)).toBe(400);
  const merge = (id: string, source: string): Promise<Answer> =>
    api.post(`/api/feedback/${id}/merge`, { sources: [source] });
  // One waits for two, and two would then wait for one.
  expect((await merge(one, three)).status).toBe(400);
  const { entry } = (await merge(two, three)).body;
  expect(entry).not.toHaveProperty("waitsFor");
  expect((await api.get(`/api/feedback/${one}`)).body.waits).toMatchObject([{ id: two, state: "waiting" }]);
  const four = await add({ description: "Four", waitsFor: [three] });
  expect(four.waits).toMatchObject([{ why: `was merged into ${two}, which is open`, leadsTo: [two] }]);
  const { changeId } = (await api.post(`/api/feedback/${two}/convert`)).body;
  expect((await api.get(`/api/feedback/${four.id}`)).body.waits).toMatchObject([
    { id: three, kind: "entry", leadsTo: [two, changeId] },
  ]);
  const five = await add({ description: "Five", waitsFor: [changeId] });
  expect(five.waits).toMatchObject([{ id: changeId, kind: "change" }]);
  expect(five.waits[0]).not.toHaveProperty("leadsTo");
});

test("two edits at once do not close a circle together", async () => {
  const [one, two] = [await add({ description: "One" }), await add({ description: "Two" })];
  const answers = await Promise.all([
    api.patch(`/api/feedback/${one.id}`, { waitsFor: [two.id] }),
    api.patch(`/api/feedback/${two.id}`, { waitsFor: [one.id] }),
  ]);
  expect(answers.map(({ status }) => status).sort()).toEqual([200, 400]);
});

test("the entries are still there after a restart", async () => {
  const listed = (await api.get("/api/feedback")).body;
  await corvi.restart();
  await waitFor("the server", async () => (await api.get("/api/feedback")).status === 200);
  expect((await api.get("/api/feedback")).body).toEqual(listed);
});
