import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, copyFile, lstat, mkdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Effect } from "effect";
import { createChange } from "../src/change/server/index.ts";
import { writeChange } from "../src/change/server/store.ts";
import { checkoutFor } from "../src/change/checkouts.ts";
import { provisionRepositories } from "../src/change/provisioning.ts";
import { configFilesRoutes } from "../src/config-files/routes.ts";
import { filesRoutes } from "../src/files/routes.ts";
import { movePath } from "../src/files/server/move.ts";
import { copyPath } from "../src/files/server/place.ts";
import { Changes } from "../src/integrations/api/capabilities.ts";
import { configPath, workspaceOf } from "../src/workspace/server/index.ts";
import type { Change } from "@corvi/changes/record";
import type { ConfigIndex } from "@corvi/contracts/config-files";
import {
  rootQuery,
  type FileContent,
  type FilePlaced,
  type FileRootRef,
  type TreeListing,
} from "@corvi/contracts/files";
import {
  checkoutsOf,
  gitRepo,
  routeFetchOf,
  runEffect,
  runSh,
  useOwnChangeRoot,
  writeTestConfig,
} from "./helpers.ts";

/**
 * The file API's other roots — a workspace's configuration directory and the shipped files — and
 * copy in every root that may change. Each kind of root is held to its folder the same way: no
 * absolute path, no `..` out, no `.git`, no symlink that leaves it. The change folder's and a
 * checkout's own rules are `fileApi.test.ts`.
 */
let tmp: string;
let change: Change;
let repo: string;
let worktree: string;
let workspaceDir: string;

const fetchRoute = routeFetchOf(filesRoutes);

const HOME: FileRootRef = { _tag: "workspace", workspace: "home" };
const BUILTIN: FileRootRef = { _tag: "builtin" };
const checkoutRoot = (): FileRootRef => ({ _tag: "checkout", change: change.id, repo });
const changeRoot = (): FileRootRef => ({ _tag: "change", change: change.id });

const get = (route: string, root: FileRootRef, query = "", method = "GET"): Promise<Response> =>
  fetchRoute(
    `/api/files${route ? `/${route}` : ""}?${rootQuery(root).toString()}${query ? `&${query}` : ""}`,
    {
      method,
    },
  );
const send = (route: string, method: string, body: object): Promise<Response> =>
  fetchRoute(`/api/files/${route}`, {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
const list = async (root: FileRootRef, dir = ""): Promise<readonly string[]> => {
  const answer = await get("list", root, `dir=${encodeURIComponent(dir)}`);
  expect(answer.status).toBe(200);
  return ((await answer.json()) as TreeListing).entries.map((entry) => `${entry.kind}:${entry.name}`);
};
const read = (root: FileRootRef, file: string): Promise<Response> =>
  get("read", root, `file=${encodeURIComponent(file)}`);
const copy = (root: FileRootRef, from: string, to: string): Promise<Response> =>
  send("copy", "POST", { root, from, to });
const errorOf = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: string }).error;
const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

beforeAll(async () => {
  tmp = await useOwnChangeRoot("file-api-roots");
  writeTestConfig({
    workspaces: [
      { id: "home", name: "Home" },
      { id: "far", name: "Far", remote: { url: "https://far.example", workspace: "x", token: "t" } },
    ],
  });
  workspaceDir = join(dirname(configPath()), "workspaces", "home");
  await rm(workspaceDir, { recursive: true, force: true });
  await writeFile(join(tmp, "secret.txt"), "outside\n");

  repo = await gitRepo(tmp, "copies");
  change = await runEffect(
    createChange({ id: "PROJ-COPY", branch: "PROJ-COPY-work", checkouts: checkoutsOf([repo]) }),
  );
  await runEffect(provisionRepositories(change));
  worktree = (await runEffect(checkoutFor(change, repo)))!;
  await writeFile(join(worktree, ".gitignore"), "build/\n");
  await mkdir(join(worktree, "src", "deep"), { recursive: true });
  await writeFile(join(worktree, "src", "main.ts"), "export {};\n");
  await writeFile(join(worktree, "src", "deep", "notes.md"), "# Notes\n");
  await writeFile(join(worktree, "run.sh"), "#!/bin/sh\n");
  await chmod(join(worktree, "run.sh"), 0o755);
  await symlink("main.ts", join(worktree, "src", "alias.ts"));
  await runSh(["git", "add", "-A"], worktree);
});

afterAll(async () => {
  await rm(workspaceDir, { recursive: true, force: true });
  await rm(tmp, { recursive: true, force: true });
});

test("a workspace without files yet lists empty, and its first file makes its folder", async () => {
  expect(await list(HOME)).toEqual([]);
  // A refused request leaves no folder behind.
  expect((await send("create", "POST", { root: HOME, file: "../made.txt" })).status).toBe(400);
  expect((await send("save", "PUT", { root: HOME, file: "nothing.md", text: "x" })).status).toBe(404);
  expect((await copy(HOME, "nothing.md", "something.md")).status).toBe(404);
  expect(await exists(workspaceDir)).toBe(false);
  const made = await send("create", "POST", {
    root: HOME,
    file: "agents/reviewer.md",
    content: "# Reviewer\n",
  });
  expect(made.status).toBe(200);
  expect(((await made.json()) as FilePlaced).file).toBe("agents/reviewer.md");
  expect(await list(HOME)).toEqual(["directory:agents"]);
  const text = (await (await read(HOME, "agents/reviewer.md")).json()) as FileContent;
  expect(text).toMatchObject({ _tag: "Text", text: "# Reviewer\n" });
  if (text._tag !== "Text") throw new Error("expected text");
  const saved = await send("save", "PUT", {
    root: HOME,
    file: "agents/reviewer.md",
    text: "# Reviewer\n\nCareful.\n",
    baseRevision: text.revision,
  });
  expect(saved.status).toBe(200);
  const moved = await send("move", "POST", {
    root: HOME,
    from: "agents/reviewer.md",
    to: "agents/review/reviewer.md",
  });
  expect(moved.status).toBe(200);
  expect(await Bun.file(join(workspaceDir, "agents", "review", "reviewer.md")).text()).toBe(
    "# Reviewer\n\nCareful.\n",
  );
});

test("a workspace's files cannot be reached out of, through any path", async () => {
  await mkdir(workspaceDir, { recursive: true });
  await symlink(join(tmp, "secret.txt"), join(workspaceDir, "escape.txt"));
  await mkdir(join(workspaceDir, ".git"), { recursive: true });
  expect(await list(HOME)).not.toContain("file:escape.txt");
  expect(await list(HOME)).not.toContain("directory:.git");
  for (const path of [
    "/etc/passwd",
    "../secret.txt",
    "agents/../../secret.txt",
    ".git/config",
    "escape.txt",
  ]) {
    expect([path, (await read(HOME, path)).status]).toEqual([path, 400]);
  }
  expect((await send("save", "PUT", { root: HOME, file: "escape.txt", text: "x" })).status).toBe(400);
  expect((await send("create", "POST", { root: HOME, file: "../made.txt" })).status).toBe(400);
  expect((await copy(HOME, "escape.txt", "kept.txt")).status).toBe(400);
  expect(await Bun.file(join(tmp, "secret.txt")).text()).toBe("outside\n");
  expect(await exists(join(workspaceDir, "kept.txt"))).toBe(false);
});

test("only a workspace this server holds is a root: an unknown one is not there, a remote one is its server's", async () => {
  expect((await get("list", { _tag: "workspace", workspace: "nowhere" })).status).toBe(404);
  const remote = await get("list", { _tag: "workspace", workspace: "far" });
  expect(remote.status).toBe(400);
  expect(await errorOf(remote)).toMatch(/remote workspace/);
  expect((await fetchRoute("/api/files/list?root=elsewhere")).status).toBe(400);
  expect((await fetchRoute("/api/files/list?root=workspace")).status).toBe(400);
});

test("the shipped files are one flat folder, by name, readable", async () => {
  const listed = await list(BUILTIN);
  expect(listed).toContain("file:brief.prompt.md");
  expect(listed).toContain("file:plan.step.md");
  expect(listed).toContain("file:feature.workflow.yaml");
  expect(listed.every((entry) => entry.startsWith("file:"))).toBe(true);
  const brief = (await (await read(BUILTIN, "brief.prompt.md")).json()) as FileContent;
  expect(brief._tag).toBe("Text");
  const all = (await (await get("all", BUILTIN)).json()) as { files: string[] };
  expect(all.files).toContain("brief.prompt.md");
  expect(all.files).toHaveLength(listed.length);
  // No folders: the old one-per-kind paths name nothing.
  expect((await read(BUILTIN, "actions/brief.prompt.md")).status).toBe(404);
  expect((await get("list", BUILTIN, "dir=actions")).status).toBe(404);
  expect((await read(BUILTIN, "nothing.prompt.md")).status).toBe(404);
});

test("the shipped files change for nothing, and are held to their folder", async () => {
  const brief = (await (await read(BUILTIN, "brief.prompt.md")).json()) as FileContent;
  if (brief._tag !== "Text") throw new Error("expected text");
  const refusals = await Promise.all([
    send("save", "PUT", {
      root: BUILTIN,
      file: "brief.prompt.md",
      text: "x",
      baseRevision: brief.revision,
    }),
    send("create", "POST", { root: BUILTIN, file: "new.md" }),
    send("move", "POST", { root: BUILTIN, from: "brief.prompt.md", to: "b.md" }),
    copy(BUILTIN, "brief.prompt.md", "copy.md"),
    get("deletion", BUILTIN, "file=brief.prompt.md"),
    get("", BUILTIN, "file=brief.prompt.md&revision=x", "DELETE"),
  ]);
  for (const refused of refusals) {
    expect(refused.status).toBe(400);
    expect(await errorOf(refused)).toMatch(/read-only/);
  }
  for (const path of ["/etc/passwd", "../secret.txt", "../../secret.txt", ".git/HEAD"]) {
    expect([path, (await read(BUILTIN, path)).status]).toEqual([path, 400]);
  }
  expect((await read(BUILTIN, "../workflow-steps/plan.step.md")).status).not.toBe(200);
});

test("a copied file keeps its mode, and is never written over something", async () => {
  const copied = await copy(checkoutRoot(), "run.sh", "tools/run-again.sh");
  expect(copied.status).toBe(200);
  expect(((await copied.json()) as FilePlaced).file).toBe("tools/run-again.sh");
  expect((await stat(join(worktree, "tools", "run-again.sh"))).mode & 0o777).toBe(0o755);
  expect(await Bun.file(join(worktree, "run.sh")).text()).toBe("#!/bin/sh\n");

  await writeFile(join(worktree, "taken.txt"), "mine\n");
  expect((await copy(checkoutRoot(), "run.sh", "taken.txt")).status).toBe(409);
  expect((await copy(checkoutRoot(), "run.sh", "run.sh")).status).toBe(409);
  expect(await Bun.file(join(worktree, "taken.txt")).text()).toBe("mine\n");
  expect((await copy(checkoutRoot(), "nothing.txt", "something.txt")).status).toBe(404);
});

test("a copied folder takes everything in it, its links as links, never into itself", async () => {
  const copied = await copy(checkoutRoot(), "src", "lib/src");
  expect(copied.status).toBe(200);
  expect(await Bun.file(join(worktree, "lib", "src", "deep", "notes.md")).text()).toBe("# Notes\n");
  expect(await readlink(join(worktree, "lib", "src", "alias.ts"))).toBe("main.ts");
  expect((await copy(checkoutRoot(), "src", "src/inner")).status).toBe(400);
  expect(await exists(join(worktree, "src", "inner"))).toBe(false);
  expect((await copy(checkoutRoot(), "", "everything")).status).toBe(400);
});

test("a copy that would carry anything out of its folder is refused before anything is written", async () => {
  await mkdir(join(worktree, "leaky"), { recursive: true });
  await writeFile(join(worktree, "leaky", "fine.txt"), "fine\n");
  await symlink(join(tmp, "secret.txt"), join(worktree, "leaky", "out.txt"));
  const leak = await copy(checkoutRoot(), "leaky", "leaky-copy");
  expect(leak.status).toBe(400);
  expect(await errorOf(leak)).toMatch(/links outside/);
  expect(await exists(join(worktree, "leaky-copy"))).toBe(false);

  // A relative link that stays inside where it is, but would point out from where the copy goes.
  await mkdir(join(worktree, "nested", "a"), { recursive: true });
  await symlink("../../README.md", join(worktree, "nested", "a", "readme"));
  const shifted = await copy(checkoutRoot(), "nested/a", "a");
  expect(shifted.status).toBe(400);
  expect(await errorOf(shifted)).toMatch(/would link outside/);
  expect(await exists(join(worktree, "a"))).toBe(false);

  // Nested further down, the same link still lands inside: copied as the link.
  expect((await copy(checkoutRoot(), "nested/a", "nested/b")).status).toBe(200);
  expect(await readlink(join(worktree, "nested", "b", "readme"))).toBe("../../README.md");
});

test("links placed beside each other cannot lead out together, and a copy that tried is taken back", async () => {
  // Each link stays inside where it is: `a` is `deep`, and `b`, through `a`, is the checkout. Copied
  // one folder up, `a` is the checkout and `b` through it the change folder above.
  await mkdir(join(worktree, "chain", "dir"), { recursive: true });
  await symlink("..", join(worktree, "chain", "dir", "a"));
  await symlink("a/..", join(worktree, "chain", "dir", "b"));
  const chained = await copy(checkoutRoot(), "chain/dir", "chained");
  expect(chained.status).toBe(400);
  expect(await errorOf(chained)).toMatch(/would link outside its folder from chained/);
  expect(await exists(join(worktree, "chained"))).toBe(false);
  // Into a folder made on the way, that folder goes too: a link three levels down that leads to
  // the top leads above it from two.
  await mkdir(join(worktree, "three", "x", "a"), { recursive: true });
  await symlink("../../../README.md", join(worktree, "three", "x", "a", "readme"));
  expect((await copy(checkoutRoot(), "three/x/a", "new-parent/a")).status).toBe(400);
  expect(await exists(join(worktree, "new-parent"))).toBe(false);

  // A link to a file that is not there yet, under a link that leaves the root: lexically inside,
  // really outside.
  await mkdir(join(worktree, "dst"), { recursive: true });
  await symlink(tmp, join(worktree, "dst", "away"));
  await mkdir(join(worktree, "srcs", "away"), { recursive: true });
  await mkdir(join(worktree, "srcs", "sub"), { recursive: true });
  await writeFile(join(worktree, "srcs", "away", "f.txt"), "f\n");
  await symlink("../away/f.txt", join(worktree, "srcs", "sub", "link"));
  const throughLink = await copy(checkoutRoot(), "srcs/sub", "dst/sub");
  expect(throughLink.status).toBe(400);
  expect(await exists(join(worktree, "dst", "sub"))).toBe(false);
});

test("a copy keeps a repository of its own and a checkout where they are", async () => {
  await mkdir(join(worktree, "vendor", "own", ".git"), { recursive: true });
  await writeFile(join(worktree, "vendor", "own", "a.txt"), "a\n");
  const nested = await copy(checkoutRoot(), "vendor", "vendor-copy");
  expect(nested.status).toBe(400);
  expect(await errorOf(nested)).toMatch(/repository of its own/);
  expect(await exists(join(worktree, "vendor-copy"))).toBe(false);
});

test("a workspace's files copy like any root's", async () => {
  await mkdir(join(workspaceDir, "agents"), { recursive: true });
  await writeFile(join(workspaceDir, "agents", "one.md"), "# One\n");
  expect((await copy(HOME, "agents", "agents-copy")).status).toBe(200);
  expect(await Bun.file(join(workspaceDir, "agents-copy", "one.md")).text()).toBe("# One\n");
  expect((await copy(HOME, "agents/one.md", "agents/one.md")).status).toBe(409);
});

test("a move carries its links only where they still stay inside, and leaves repositories alone", async () => {
  await mkdir(join(worktree, "movable", "a"), { recursive: true });
  await symlink("../../README.md", join(worktree, "movable", "a", "readme"));
  const shifted = await send("move", "POST", { root: checkoutRoot(), from: "movable/a", to: "moved-a" });
  expect(shifted.status).toBe(400);
  expect(await errorOf(shifted)).toMatch(/would link outside its folder from moved-a: it is not moved/);
  // Put back where it was.
  expect(await readlink(join(worktree, "movable", "a", "readme"))).toBe("../../README.md");
  expect(await exists(join(worktree, "moved-a"))).toBe(false);
  expect(
    (await send("move", "POST", { root: checkoutRoot(), from: "three/x/a", to: "new-home/a" })).status,
  ).toBe(400);
  expect(await exists(join(worktree, "new-home"))).toBe(false);
  expect(await readlink(join(worktree, "three", "x", "a", "readme"))).toBe("../../../README.md");
  // One level down instead, the link still lands inside: moved as the link.
  expect(
    (await send("move", "POST", { root: checkoutRoot(), from: "movable/a", to: "movable/b" })).status,
  ).toBe(200);
  expect(await readlink(join(worktree, "movable", "b", "readme"))).toBe("../../README.md");

  const nested = await send("move", "POST", { root: checkoutRoot(), from: "vendor", to: "vendored" });
  expect(nested.status).toBe(400);
  expect(await errorOf(nested)).toMatch(/repository of its own/);
  expect(await exists(join(worktree, "vendor", "own", ".git"))).toBe(true);
});

test("a new path is confined before anything there is looked at", async () => {
  // The same answer whether or not the file outside is there: no 409 through a link out.
  await symlink(tmp, join(worktree, "outward"));
  for (const file of ["outward/secret.txt", "outward/not-there.txt"]) {
    const made = await send("create", "POST", { root: checkoutRoot(), file });
    expect([file, made.status]).toEqual([file, 400]);
  }
  // A link that leads nowhere is no folder to make things in: a refusal, not a failure.
  await symlink(join(tmp, "nowhere", "missing"), join(worktree, "dangling"));
  for (const file of ["dangling/child.txt", "dangling/sub/child.txt"]) {
    const made = await send("create", "POST", { root: checkoutRoot(), file });
    expect([file, made.status]).toEqual([file, 400]);
    expect(await errorOf(made)).toMatch(/leads nowhere/);
  }
  // In the change folder a record that is there is refused as a record, not as taken.
  const record = await send("create", "POST", { root: changeRoot(), file: "change.json" });
  expect(record.status).toBe(400);
});

test("a shelf is not saved over from here", async () => {
  const shelf = join(worktree, "..", "shelves", "copies", "kept.patch");
  await mkdir(dirname(shelf), { recursive: true });
  await writeFile(shelf, "diff\n");
  const saved = await send("save", "PUT", {
    root: changeRoot(),
    file: "shelves/copies/kept.patch",
    text: "x",
  });
  expect(saved.status).toBe(400);
  expect(await errorOf(saved)).toMatch(/Shelves list/);
  expect(await Bun.file(shelf).text()).toBe("diff\n");
});

test("in a checkout a copy git ignores says so", async () => {
  const copied = await copy(checkoutRoot(), "src/main.ts", "build/main.ts");
  expect(copied.status).toBe(200);
  expect(await copied.json()).toEqual({ file: "build/main.ts", ignored: true });
});

test("in the change folder a copy lands off the records, the shelves and the checkouts", async () => {
  const folder = join(worktree, "..");
  await writeFile(join(folder, "notes.md"), "notes\n");
  expect((await copy(changeRoot(), "notes.md", "notes-copy.md")).status).toBe(200);
  expect(await Bun.file(join(folder, "notes-copy.md")).text()).toBe("notes\n");
  expect((await copy(changeRoot(), "notes.md", "plan.json")).status).toBe(400);
  expect((await copy(changeRoot(), "notes.md", "shelves/notes.md")).status).toBe(400);
  // A record or a shelf is only read by a copy: copied out, it is a file like any other.
  expect((await copy(changeRoot(), "change.json", "notes/record.json")).status).toBe(200);
  expect(await Bun.file(join(folder, "notes", "record.json")).text()).toBe(
    await Bun.file(join(folder, "change.json")).text(),
  );
  await mkdir(join(folder, "shelves", "kept"), { recursive: true });
  await writeFile(join(folder, "shelves", "kept", "a.patch"), "diff\n");
  expect((await copy(changeRoot(), "shelves/kept/a.patch", "a.patch")).status).toBe(200);
  expect((await copy(changeRoot(), "shelves/kept/a.patch", "shelves/kept/b.patch")).status).toBe(400);
  // Moved, a record and a shelf stay where they are.
  const moved = await send("move", "POST", { root: changeRoot(), from: "change.json", to: "record.json" });
  expect(moved.status).toBe(400);
  expect(await exists(join(folder, "record.json"))).toBe(false);
  const checkout = worktree.slice(folder.length + 1);
  expect((await copy(changeRoot(), checkout, "checkout-copy")).status).toBe(400);
  expect((await copy(changeRoot(), "notes.md", `${checkout}/notes.md`)).status).toBe(400);
  expect(await exists(join(worktree, "notes.md"))).toBe(false);
  // A folder holding a link to the checkout: refused, the link named for what it is.
  await mkdir(join(folder, "links"), { recursive: true });
  await symlink(worktree, join(folder, "links", "checkout"));
  const linked = await copy(changeRoot(), "links", "links-copy");
  expect(linked.status).toBe(400);
  expect(await errorOf(linked)).toMatch(/links\/checkout links to a repository of this change/);
  expect(await exists(join(folder, "links-copy"))).toBe(false);
});

describe("between the roots of one change", () => {
  const across = (
    route: "move" | "copy",
    from: readonly [FileRootRef, string],
    to: readonly [FileRootRef, string],
  ): Promise<Response> => send(route, "POST", { root: from[0], from: from[1], to: to[1], toRoot: to[0] });
  /** A folder of the change folder with a program, bytes that are no text, and a link beside them. */
  const makeKit = async (name: string): Promise<string> => {
    const kit = join(worktree, "..", name);
    await mkdir(join(kit, "bin"), { recursive: true });
    await writeFile(join(kit, "bin", "run.sh"), "#!/bin/sh\n");
    await chmod(join(kit, "bin", "run.sh"), 0o755);
    await writeFile(join(kit, "blob.bin"), Buffer.from([0, 255, 1, 254]));
    await symlink("bin/run.sh", join(kit, "start"));
    return kit;
  };
  const expectKit = async (kit: string): Promise<void> => {
    expect((await stat(join(kit, "bin", "run.sh"))).mode & 0o777).toBe(0o755);
    expect([...new Uint8Array(await Bun.file(join(kit, "blob.bin")).arrayBuffer())]).toEqual([
      0, 255, 1, 254,
    ]);
    expect(await readlink(join(kit, "start"))).toBe("bin/run.sh");
  };

  test("a folder is copied with its modes, bytes and links, and moved back", async () => {
    const kit = await makeKit("kit");
    expect((await across("copy", [changeRoot(), "kit"], [checkoutRoot(), "tools/kit"])).status).toBe(200);
    await expectKit(kit);
    await expectKit(join(worktree, "tools", "kit"));

    expect((await across("move", [checkoutRoot(), "tools/kit"], [changeRoot(), "kit"])).status).toBe(409);
    const moved = await across("move", [checkoutRoot(), "tools/kit"], [changeRoot(), "kit-back"]);
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ file: "kit-back" });
    await expectKit(join(worktree, "..", "kit-back"));
    expect(await exists(join(worktree, "tools", "kit"))).toBe(false);
  });

  test("the answer says when git ignores it where it landed", async () => {
    await writeFile(join(worktree, "..", "made.js"), "x\n");
    const copied = await across("copy", [changeRoot(), "made.js"], [checkoutRoot(), "build/made.js"]);
    expect(await copied.json()).toEqual({ file: "build/made.js", ignored: true });
  });

  test("each root keeps its own rules, and a refused one changes neither", async () => {
    const folder = join(worktree, "..");
    const refused = async (response: Promise<Response>): Promise<string> => {
      const answer = await response;
      expect(answer.status).toBe(400);
      return errorOf(answer);
    };
    // A record is copied out, never moved out; its name and the shelves' are not taken.
    expect(
      (await across("copy", [changeRoot(), "change.json"], [checkoutRoot(), "record.json"])).status,
    ).toBe(200);
    expect(
      await refused(across("move", [changeRoot(), "change.json"], [checkoutRoot(), "gone.json"])),
    ).toMatch(/read-only/);
    expect(await refused(across("copy", [checkoutRoot(), "run.sh"], [changeRoot(), "plan.json"]))).toMatch(
      /records/,
    );
    expect(
      await refused(across("move", [checkoutRoot(), "run.sh"], [changeRoot(), "shelves/run.sh"])),
    ).toMatch(/shelves/);
    expect(await refused(across("copy", [checkoutRoot(), "src"], [changeRoot(), "../src"]))).toMatch(
      /inside the folder/,
    );
    // A link that would lead out of where it lands: the move is taken back, its folders too.
    await mkdir(join(worktree, "linked"), { recursive: true });
    await symlink("../src/main.ts", join(worktree, "linked", "main.ts"));
    for (const route of ["move", "copy"] as const) {
      const said = await refused(across(route, [checkoutRoot(), "linked"], [changeRoot(), "new/linked"]));
      expect(said).toMatch(/linked\/main.ts would link outside its folder/);
      expect(await exists(join(folder, "new"))).toBe(false);
      expect(await readlink(join(worktree, "linked", "main.ts"))).toBe("../src/main.ts");
    }
    const git = await send("move", "POST", {
      root: checkoutRoot(),
      from: "run.sh",
      to: "run.sh",
      toRoot: changeRoot(),
      git: true,
    });
    expect(await refused(Promise.resolve(git))).toMatch(/one checkout/);
    expect(await exists(join(worktree, "run.sh"))).toBe(true);
  });

  test("nothing goes to another change, or between a change and another kind of root", async () => {
    const others: readonly FileRootRef[] = [
      { _tag: "change", change: "PROJ-OTHER" },
      { _tag: "workspace", workspace: "home" },
      { _tag: "builtin" },
    ];
    for (const root of others)
      for (const route of ["move", "copy"] as const) {
        const answer = await across(route, [checkoutRoot(), "run.sh"], [root, "run.sh"]);
        expect(answer.status).toBe(400);
        expect(await errorOf(answer)).toMatch(/only within one change/);
      }
    expect(await exists(join(worktree, "run.sh"))).toBe(true);
  });

  /** A move where the two roots are on different file systems; `during` runs as the rename fails,
   * `copied` after each file is copied. */
  const moveFar = (
    from: string,
    to: string,
    during: () => Promise<void> = async () => {},
    copied: () => Promise<void> = async () => {},
  ): Promise<string> => {
    const far = async (): Promise<void> => {
      await during();
      throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
    };
    return runEffect(
      movePath(
        changeRoot(),
        { from, to, toRoot: checkoutRoot() },
        {
          link: far,
          rename: far,
          copyFile: (source, target, mode) => copyFile(source, target, mode).then(copied),
        },
      ).pipe(
        Effect.map((placed) => placed.file),
        Effect.catch((error) => Effect.succeed(`${error._tag}: ${error.message}`)),
      ),
    );
  };

  test("to another file system, a move is a whole copy and then a delete", async () => {
    const kit = await makeKit("far-kit");
    expect(await moveFar("far-kit", "far/kit")).toBe("far/kit");
    await expectKit(join(worktree, "far", "kit"));
    expect(await exists(kit)).toBe(false);
    await writeFile(join(worktree, "..", "far.txt"), "one\n");
    expect(await moveFar("far.txt", "far/one.txt")).toBe("far/one.txt");
    expect(await Bun.file(join(worktree, "far", "one.txt")).text()).toBe("one\n");
    expect(await exists(join(worktree, "..", "far.txt"))).toBe(false);
  });

  test("to another file system, what is written while it is copied is not lost", async () => {
    const folder = join(worktree, "..", "busy");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "a.txt"), "one\n");
    const said = await moveFar("busy", "far/busy", undefined, () =>
      writeFile(join(folder, "a.txt"), "one and more\n"),
    );
    expect(said).toBe("ConflictError: busy changed while it was moved: it is not moved");
    expect(await Bun.file(join(folder, "a.txt")).text()).toBe("one and more\n");
    expect(await exists(join(worktree, "far", "busy"))).toBe(false);
  });

  test("a move carries a link that leads nowhere on either side of a file system, and refuses one that would lead out", async () => {
    const folder = join(worktree, "..");
    for (const name of ["loose-near", "loose-far"]) {
      await mkdir(join(folder, name), { recursive: true });
      await symlink("nowhere", join(folder, name, "loose"));
    }
    expect((await across("move", [changeRoot(), "loose-near"], [checkoutRoot(), "loose-near"])).status).toBe(
      200,
    );
    expect(await moveFar("loose-far", "loose-far")).toBe("loose-far");
    for (const name of ["loose-near", "loose-far"]) {
      expect(await readlink(join(worktree, name, "loose"))).toBe("nowhere");
      expect(await exists(join(folder, name))).toBe(false);
    }
    await writeFile(join(folder, "beside.txt"), "beside\n");
    await mkdir(join(folder, "leads-out"), { recursive: true });
    await symlink("../beside.txt", join(folder, "leads-out", "beside"));
    expect(await moveFar("leads-out", "leads-out")).toMatch(
      /leads-out\/beside would link outside its folder/,
    );
    expect(await readlink(join(folder, "leads-out", "beside"))).toBe("../beside.txt");
    expect(await exists(join(worktree, "leads-out"))).toBe(false);
  });

  test("to another file system, a folder holding what cannot be copied stays whole", async () => {
    const folder = join(worktree, "..", "piped");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "a.txt"), "one\n");
    await runSh(["mkfifo", "pipe"], folder);
    expect(await moveFar("piped", "piped")).toMatch(/piped\/pipe is neither a file/);
    expect(await exists(join(folder, "pipe"))).toBe(true);
    expect(await exists(join(folder, "a.txt"))).toBe(true);
    expect(await exists(join(worktree, "piped"))).toBe(false);
  });

  // Root may remove anything, so nothing would fail.
  test.skipIf(process.getuid?.() === 0)(
    "to another file system, a source that cannot be deleted leaves a file where it was, and a folder's copy whole",
    async () => {
      const locked = join(worktree, "..", "locked-far");
      await mkdir(join(locked, "inner"), { recursive: true });
      await writeFile(join(locked, "one.txt"), "one\n");
      await writeFile(join(locked, "inner", "two.txt"), "two\n");
      await chmod(locked, 0o555);
      try {
        expect(await moveFar("locked-far/one.txt", "unlocked/one.txt")).toMatch(/^BadRequestError/);
        expect(await Bun.file(join(locked, "one.txt")).text()).toBe("one\n");
        expect(await exists(join(worktree, "unlocked"))).toBe(false);

        expect(await moveFar("locked-far/inner", "unlocked/inner")).toMatch(
          /locked-far\/inner was copied whole to unlocked\/inner, but not all of it could be deleted/,
        );
        expect(await Bun.file(join(worktree, "unlocked", "inner", "two.txt")).text()).toBe("two\n");
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  test("to another file system, a name taken meanwhile is not written over, and nothing is lost", async () => {
    const source = join(worktree, "..", "raced.txt");
    await writeFile(source, "mine\n");
    const target = join(worktree, "raced.txt");
    expect(await moveFar("raced.txt", "raced.txt", () => writeFile(target, "theirs\n"))).toMatch(
      /^ConflictError/,
    );
    expect(await Bun.file(source).text()).toBe("mine\n");
    expect(await Bun.file(target).text()).toBe("theirs\n");
  });
});

test("a finished change's roots copy nothing", async () => {
  const finishedChanges = Effect.gen(function* () {
    const changes = yield* Changes;
    return {
      ...changes,
      read: (id: string) =>
        Effect.map(changes.read(id), (found) =>
          found ? { ...found, completedAt: "2026-01-02T00:00:00Z" } : found,
        ),
    };
  });
  for (const root of [changeRoot(), checkoutRoot()]) {
    const outcome = await runEffect(
      Effect.gen(function* () {
        const changes = yield* finishedChanges;
        return yield* copyPath(root, { from: "README.md", to: "README-copy.md" }).pipe(
          Effect.provideService(Changes, changes),
          Effect.map(() => "copied"),
          Effect.catch((error) => Effect.succeed(error.message)),
        );
      }),
    );
    expect([root._tag, outcome]).toEqual([root._tag, expect.stringMatching(/finished/)]);
  }
  expect(await exists(join(worktree, "README-copy.md"))).toBe(false);
});

test("what names a workspace file includes a checkout's own files, and .corvi leaving asks for them all", async () => {
  const fetchConfig = routeFetchOf(configFilesRoutes);
  // The change's own workspace: the one whose files its checkouts' files may name.
  const workspace = workspaceOf(change).id;
  const own = join(dirname(configPath()), "workspaces", workspace);
  await mkdir(own, { recursive: true });
  await writeFile(join(own, "roots-check.step.md"), "---\nlabel: Check\n---\nCheck it.\n");
  await mkdir(join(worktree, ".corvi", "workflow-templates"), { recursive: true });
  await writeFile(
    join(worktree, ".corvi", "workflow-templates", "uses-workspace.workflow.yaml"),
    "label: Uses the workspace's\nsteps:\n  - { id: a, step: workspace:roots-check, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  const references = async (query: string): Promise<readonly { where: string; value: string }[]> => {
    const response = await fetchConfig(`/api/config/references?${query}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { references: { where: string; value: string }[] }).references;
  };
  const moving = await references(
    `${rootQuery({ _tag: "workspace", workspace })}&from=roots-check.step.md&to=roots-checked.step.md`,
  );
  expect(moving).toContainEqual(
    expect.objectContaining({
      where: "workflow-templates/uses-workspace.workflow.yaml",
      value: "workspace:roots-check",
    }),
  );
  // The checkout's .corvi leaving: every reference to a file in it (here, none outside it names
  // one), and the lookup is made rather than refused.
  expect(await references(`${rootQuery(checkoutRoot())}&from=.corvi`)).toEqual([]);
  await rm(join(own, "roots-check.step.md"));
  await rm(join(worktree, ".corvi"), { recursive: true, force: true });
});

test("a checkout's old .corvi/actions/ is reported, and moved apart on asking under the workspace's rules", async () => {
  const fetchConfig = routeFetchOf(configFilesRoutes);
  const corvi = join(worktree, ".corvi");
  const present = async (root: FileRootRef): Promise<boolean> => {
    const response = await fetchConfig(`/api/config/actions-folder?${rootQuery(root).toString()}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { present: boolean }).present;
  };
  const split = (root: FileRootRef): Promise<Response> =>
    fetchConfig("/api/config/actions-folder", {
      method: "POST",
      body: JSON.stringify({ root }),
      headers: { "content-type": "application/json" },
    });
  expect(await present(checkoutRoot())).toBe(false);
  await mkdir(join(corvi, "actions", "review"), { recursive: true });
  await mkdir(join(corvi, "prompts"), { recursive: true });
  await writeFile(
    join(corvi, "actions", "review", "test.script.md"),
    "---\nlabel: Test\nkind: command\n---\nbun test\n",
  );
  await writeFile(join(corvi, "actions", "taken.prompt.md"), "---\nlabel: Mine\n---\nOne.\n");
  await writeFile(join(corvi, "prompts", "taken.prompt.md"), "---\nlabel: There\n---\nTwo.\n");
  expect(await present(checkoutRoot())).toBe(true);
  // Only a checkout's is moved on asking: a workspace's was split when its server started.
  expect(await present(HOME)).toBe(false);
  expect((await split(HOME)).status).toBe(400);

  const response = await split(checkoutRoot());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    moved: [{ from: "actions/review/test.script.md", to: "scripts/review/test.script.md" }],
    left: [{ path: "actions/taken.prompt.md", why: "prompts/taken.prompt.md is already there" }],
  });
  expect(await Bun.file(join(corvi, "scripts", "review", "test.script.md")).text()).toBe(
    "---\nlabel: Test\n---\nbun test\n",
  );
  expect(await Bun.file(join(corvi, "prompts", "taken.prompt.md")).text()).toBe(
    "---\nlabel: There\n---\nTwo.\n",
  );
  // What stayed keeps the folder, and the offer.
  expect(await exists(join(corvi, "actions", "taken.prompt.md"))).toBe(true);
  expect(await exists(join(corvi, "actions", "review"))).toBe(false);
  expect(await present(checkoutRoot())).toBe(true);

  // A repository named by another path with the same last name is not this checkout.
  const elsewhere: FileRootRef = {
    _tag: "checkout",
    change: change.id,
    repo: join(tmp, "other", basename(repo)),
  };
  expect((await split(elsewhere)).status).toBe(400);
  expect(await exists(join(corvi, "actions", "taken.prompt.md"))).toBe(true);

  // A finished change's checkout is a record: nothing is moved.
  await rm(join(corvi, "prompts", "taken.prompt.md"));
  await runEffect(writeChange({ ...change, completedAt: "2026-01-02T00:00:00Z" }));
  try {
    const refused = await split(checkoutRoot());
    expect(refused.status).toBe(400);
    expect(await errorOf(refused)).toMatch(/finished/);
    expect(await exists(join(corvi, "actions", "taken.prompt.md"))).toBe(true);
  } finally {
    await runEffect(writeChange(change));
  }

  // An `actions/` folder with only other files has nothing to move: not offered again.
  await rm(join(corvi, "actions", "taken.prompt.md"));
  await writeFile(join(corvi, "actions", "README.md"), "Notes.\n");
  expect(await present(checkoutRoot())).toBe(false);
  // Nor one with only a link in it: the link is neither moved nor removed.
  await rm(join(corvi, "actions", "README.md"));
  await symlink(join(tmp, "secret.txt"), join(corvi, "actions", "link.script.md"));
  expect(await present(checkoutRoot())).toBe(false);
  await rm(corvi, { recursive: true, force: true });

  // A `.corvi` that links elsewhere is not walked, and what it points at is left as it is.
  const outside = join(tmp, "outside-corvi");
  await mkdir(join(outside, "actions"), { recursive: true });
  await writeFile(join(outside, "actions", "far.script.md"), "---\nlabel: Far\nkind: command\n---\nls\n");
  await symlink(outside, corvi);
  try {
    expect(await present(checkoutRoot())).toBe(false);
    expect(await (await split(checkoutRoot())).json()).toEqual({ moved: [], left: [] });
    expect(await exists(join(outside, "actions", "far.script.md"))).toBe(true);
    expect(await Bun.file(join(outside, "actions", "far.script.md")).text()).toContain("kind: command");
  } finally {
    await rm(corvi, { force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("a checkout's docs/ holds its principles and decisions: indexed, checked as one graph, renamed with what names them", async () => {
  const fetchConfig = routeFetchOf(configFilesRoutes);
  const workspace = workspaceOf(change).id;
  const own = join(dirname(configPath()), "workspaces", workspace);
  const docs = join(worktree, "docs");
  const put = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  // Reviewed today, so no node is stale but the one left without a date.
  const today = new Date().toISOString().slice(0, 10);
  const decision = (from: string, because = "it follows"): string =>
    `---\nsummary: S\nfrom:\n  # why\n  - id: ${from}\n    because: ${because}\ncontext: C\nreviewed: ${today}\n---\n\nBody\n`;
  await put(join(docs, "principles/simplicity.principle.md"), "---\nsummary: Simple\ncontext: Now\n---\n");
  await put(join(docs, "principles/decisions/files.decision.md"), decision("simplicity"));
  await put(join(docs, "principles/decisions/deeper.decision.md"), decision("files"));
  await put(join(docs, "principles/decisions/lazy.decision.md"), decision("simplicity", '""'));
  await put(join(docs, "a/dup.principle.md"), `---\nsummary: One\ncontext: Now\nreviewed: ${today}\n---\n`);
  await put(join(docs, "b/dup.decision.md"), decision("simplicity"));
  await put(join(docs, "principles/decisions/which.decision.md"), decision("dup"));
  await put(join(docs, "principles/decisions/mine.decision.md"), decision("personal"));
  await put(
    join(own, "personal.principle.md"),
    `---\nsummary: Mine\ncontext: Now\nreviewed: ${today}\n---\n`,
  );
  // Not configuration: a decision in .corvi/, and a script in docs/.
  await put(join(worktree, ".corvi/stray.decision.md"), decision("simplicity"));
  await put(join(docs, "run.script.md"), "---\nlabel: Run\n---\necho\n");

  const indexed = async (): Promise<ConfigIndex["files"]> => {
    const response = await fetchConfig(`/api/config/index?${rootQuery(checkoutRoot())}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as ConfigIndex).files;
  };
  try {
    const files = await indexed();
    const byPath = new Map(files.map((file) => [file.path, file]));
    // Text only for the types asked for, and the file's own.
    expect(files.some((file) => file.text !== undefined)).toBe(false);
    const asked = async (textOf: string): Promise<Response> =>
      fetchConfig(`/api/config/index?${rootQuery(checkoutRoot())}&textOf=${textOf}`);
    const texts = ((await (await asked("decision")).json()) as ConfigIndex).files;
    expect(texts.find((file) => file.path === "docs/principles/decisions/files.decision.md")?.text).toBe(
      decision("simplicity"),
    );
    expect(texts.find((file) => file.type === "principle")?.text).toBeUndefined();
    expect((await asked("decision,nonsense")).status).toBe(400);
    expect(byPath.get("docs/principles/decisions/files.decision.md")).toMatchObject({
      type: "decision",
      id: "principles/decisions/files",
      key: `repository:${basename(repo)}:principles/decisions/files`,
    });
    expect(byPath.get("docs/principles/decisions/files.decision.md")?.problems).toBeUndefined();
    expect(byPath.get("docs/principles/simplicity.principle.md")?.type).toBe("principle");
    expect(byPath.has(".corvi/stray.decision.md")).toBe(false);
    expect(byPath.has("docs/run.script.md")).toBe(false);
    expect(byPath.get("docs/principles/decisions/lazy.decision.md")?.problems).toEqual([
      'from "simplicity": because is required — why does this follow from it?',
    ]);
    expect(byPath.get("docs/principles/decisions/which.decision.md")?.problems?.[0]).toMatch(
      /"dup" names several principle or decision files/,
    );
    expect(byPath.get("docs/a/dup.principle.md")?.warnings).toHaveLength(1);
    // Never reviewed: worth a look, never a problem.
    expect(byPath.get("docs/principles/simplicity.principle.md")?.warnings).toEqual([
      "context last reviewed never: does it still hold?",
    ]);
    expect(byPath.get("docs/principles/decisions/mine.decision.md")?.problems).toBeUndefined();
    expect(byPath.get("docs/principles/decisions/mine.decision.md")?.warnings).toEqual([
      'from "personal" names a workspace file: others working on the repository do not have it',
    ]);

    // A rename rewrites every `from` that names the file, keeping the rest as written.
    const moved = await fetchConfig("/api/config/move", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        root: checkoutRoot(),
        from: "docs/principles/simplicity.principle.md",
        to: "docs/principles/simple.principle.md",
        rewrite: true,
      }),
    });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as { rewritten: number }).rewritten).toBe(3);
    expect(await Bun.file(join(docs, "principles/decisions/files.decision.md")).text()).toBe(
      decision("simple"),
    );
    expect(
      (await indexed()).find((file) => file.path === "docs/principles/decisions/files.decision.md")?.problems,
    ).toBeUndefined();

    // Out of docs/ into .corvi/ is leaving: what names it cannot follow.
    const leaving = await fetchConfig(
      `/api/config/references?${rootQuery(checkoutRoot())}&from=${encodeURIComponent(
        "docs/principles/decisions/files.decision.md",
      )}&to=${encodeURIComponent(".corvi/files.decision.md")}`,
    );
    expect(
      ((await leaving.json()) as { references: { value: string; rewritten: string }[] }).references,
    ).toEqual([expect.objectContaining({ value: "files", rewritten: "files" })]);
    // Out of both, into the checkout's own files, is leaving as well.
    const out = await fetchConfig(
      `/api/config/references?${rootQuery(checkoutRoot())}&from=${encodeURIComponent(
        "docs/principles/decisions/files.decision.md",
      )}&to=${encodeURIComponent("src/files.decision.md")}`,
    );
    expect(((await out.json()) as { references: { value: string; rewritten: string }[] }).references).toEqual(
      [expect.objectContaining({ value: "files", rewritten: "files" })],
    );
  } finally {
    await rm(docs, { recursive: true, force: true });
    await rm(join(worktree, ".corvi"), { recursive: true, force: true });
    await rm(join(own, "personal.principle.md"), { force: true });
  }
});
