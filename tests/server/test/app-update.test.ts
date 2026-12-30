/** The installed app that updates itself from its own checkout, and puts the Android app on a phone.
 *
 * Nothing real is ever updated. The checkout is the server's own folder, with a remote in it; `bun` is a
 * stand-in; and `git` refuses to work anywhere else. The server is only told that it is the installed app
 * once it has shown that it takes that folder for its checkout. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { put, pushedByColleague } from "../src/checkouts.ts";
import { pairDevice } from "../src/machines.ts";
import { standIn } from "../src/programs.ts";
import { git, repositoryWithRemote, remoteOf } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const ANDROID = "data/corvi/android";
/** A file of the made-up checkout, which has nothing to do with this one's. */
const inFolder = (app: string, path: string): string => join("apps", app, path);

/** `git`, for this folder only: in it, and with `-C` to somewhere in it. */
const guardedGit = (root: string): Promise<void> =>
  standIn(
    root,
    "git",
    `inside() { case "$(cd "$1" 2>/dev/null && pwd -P)/" in '${root}/'*) ;; *) echo "outside the test: $1" >&2; exit 1 ;; esac; }
inside .
before=
for arg; do
  case "$before" in -C|--git-dir) inside "$arg" ;; esac
  case "$arg" in --git-dir=*|--work-tree*) echo "not in this test: $arg" >&2; exit 1 ;; esac
  before="$arg"
done
exec '${Bun.which("git")}' "$@"`,
  );

/** `bun`, which only notes in which folder it was asked for what. A file `hold` keeps it busy, and one
 * `fail` names what it cannot do. */
const guardedBun = (root: string): Promise<void> =>
  standIn(
    root,
    "bun",
    `echo "$(pwd -P)|$*" >> '${root}/bun.calls'
while [ -e '${root}/hold' ]; do sleep 0.05; done
if [ -e '${root}/fail' ]; then case "$*" in *"$(cat '${root}/fail')"*) echo "no luck today" >&2; exit 1 ;; esac; fi
case "$*" in
  *" --phones") cat '${root}/phones.json' ;;
  *" --offer "*)
    mkdir -p "$3" && printf 'the app' > "$3/corvi.apk"
    printf '{"id":"new","sha256":"abc","size":7,"root":"%s","builtAt":"%s"}' "$(pwd -P)" "$('${process.execPath}' -p 'new Date().toISOString()')" > "$3/offer.json" ;;
esac`,
  );

const env: Record<string, string> = {};
const corvi = suite("suite-app-update", {
  env,
  before: async (root) => {
    await guardedGit(root);
    await guardedBun(root);
    await repositoryWithRemote(root, "app");
    await pushedByColleague(root, "app", {
      [inFolder("android", "src/build.ts")]: "throw new Error('never run');\n",
    });
    // Everything else in this folder is not of the checkout.
    await git(root, "init", "--quiet", "-b", "main");
    await Bun.write(join(root, ".git/info/exclude"), "*\n");
    await git(root, "remote", "add", "origin", remoteOf(root, "app"));
    await git(root, "fetch", "--quiet", "origin");
    await git(root, "reset", "--quiet", "--hard", "origin/main");
    await git(root, "branch", "--quiet", "--set-upstream-to=origin/main", "main");
    await git(root, "remote", "set-head", "origin", "main");
  },
});
const { api } = corvi;

type Step = { id: string; state: string; detail?: string };
type Status = {
  eligible: boolean;
  behind: number;
  commits: { sha: string; subject: string }[];
  refusal?: string;
  reason?: string;
  progress: { steps: Step[]; finishedAt?: string; error?: string } | null;
  restartPending: boolean;
  worktrees?: { path: string; main: boolean; current: boolean }[];
};
const status = async (): Promise<Status> => (await api.get("/api/app/update")).body;
const start = (): Promise<Answer> => api.post("/api/app/update");
const steps = async (): Promise<string[]> =>
  ((await status()).progress?.steps ?? []).map(({ id, state }) => `${id} ${state}`);
/** The steps, and why one failed: for a test that waits, to say so. */
const stands = async (): Promise<object> => {
  const { progress } = await status();
  return {
    steps: (progress?.steps ?? []).map(({ id, state }) => `${id} ${state}`),
    error: progress?.error ?? "",
  };
};
const finished = async (): Promise<Status> => {
  await waitFor("the run to end", async () => (await status()).progress?.finishedAt !== undefined);
  return status();
};
const head = (): Promise<string> => git(corvi.root(), "rev-parse", "HEAD");
const released = (name = "new.txt"): Promise<void> =>
  pushedByColleague(corvi.root(), "app", { [name]: "x\n" });
/** What `bun` was asked to do since the last time this was read, but for a question. */
const ran = async (): Promise<string[]> => {
  const log = join(corvi.root(), "bun.calls");
  const lines = (await readFile(log, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");
  await rm(log, { force: true });
  return lines
    .filter((line) => !/--(check|phones)$/.test(line))
    .map((line) => line.replace(corvi.root(), "."));
};
const hold = (): Promise<string> => corvi.write("hold", "");
const letGo = (): Promise<void> => rm(join(corvi.root(), "hold"));

beforeAll(async () => {
  // Only the server whose checkout this is offers this app.
  await corvi.write(`${ANDROID}/corvi.apk`, "old app");
  const offer = { id: "old", sha256: "abc", size: 7, builtAt: "2026-01-01T00:00:00.000Z" };
  await corvi.write(`${ANDROID}/offer.json`, { ...offer, root: corvi.root() });
  if ((await api.get("/api/android-app")).body.offer?.id !== "old")
    throw new Error("the server does not run from the test's folder");
  env.CORVI_APP_KIND = "app";
  await corvi.restart();
}, 60_000);

test("an app without anything new says so, and an update of it is nothing", async () => {
  expect(await status()).toMatchObject({
    eligible: true,
    behind: 0,
    commits: [],
    progress: null,
    restartPending: false,
    worktrees: [{ path: corvi.root(), main: true, current: true }],
  });
  expect((await start()).status).toBe(200);
  expect((await status()).progress).toBeNull();
  expect(await ran()).toEqual([]);
});

test("a check finds what is new, and tells it to every page once", async () => {
  await released();
  // Nobody has looked yet.
  expect((await status()).behind).toBe(0);
  const stream = await corvi.events();
  await stream.next(({ event }) => event === "open");
  const checked = (await api.post("/api/app/update/check")).body;
  expect(checked).toMatchObject({ behind: 1, commits: [{ subject: "of a colleague" }] });
  expect(checked).not.toHaveProperty("refusal");
  await stream.next(({ event }) => event === "update");
  expect(await status()).toEqual(checked);
  await api.post("/api/app/update/check");
  await api.post("/api/changes", { id: "AFTER", state: "Ideation" });
  await stream.next(({ event }) => event === "changes");
  expect(stream.received.filter(({ event }) => event === "update")).toHaveLength(1);
});

test("a checkout with work of its own in it is not updated", async () => {
  const before = await head();
  const refused = async (): Promise<void> => {
    expect((await start()).status).toBe(400);
    expect(await head()).toBe(before);
  };
  await put(corvi.root(), { "README.md": "work\n" });
  expect((await status()).refusal).toBeString();
  await refused();
  await git(corvi.root(), "checkout", "--quiet", "README.md");
  expect(await status()).not.toHaveProperty("refusal");

  await git(corvi.root(), "commit", "--quiet", "--allow-empty", "-m", "mine");
  const mine = await head();
  expect((await status()).refusal).toBeString();
  expect((await start()).status).toBe(400);
  expect(await head()).toBe(mine);
  await git(corvi.root(), "reset", "--quiet", "--hard", before);

  await git(corvi.root(), "switch", "--quiet", "-c", "feature");
  expect(await status()).toMatchObject({ eligible: false, reason: expect.stringContaining("main") });
  await refused();
  await git(corvi.root(), "switch", "--quiet", "main");
  expect((await status()).progress).toBeNull();
  expect(await ran()).toEqual([]);
});

test("an update goes step by step, one at a time, and asks for a restart", async () => {
  await hold();
  const started = await start();
  expect(started.status).toBe(202);
  expect(started.body.progress.steps.map(({ id }: Step) => id)).toEqual(["pull", "install", "reinstall"]);
  await until(stands, { steps: ["pull done", "install running", "reinstall waiting"], error: "" });
  expect(await status()).toMatchObject({ behind: 0, restartPending: false });
  // Anything else that builds waits its turn, by being refused.
  expect((await start()).status).toBe(409);
  expect((await api.post("/api/app/update/install", { path: corvi.root() })).status).toBe(409);
  expect((await api.post("/api/android-app/install", { serial: "x" })).status).toBe(409);
  await corvi.write("scripts/voice-setup.ts", "throw new Error('never run');\n");
  expect((await api.post("/api/voice/setup", {})).status).toBe(409);
  expect((await api.get("/api/voice")).body.setup).toBeNull();
  await letGo();
  const done = await finished();
  expect(done.restartPending).toBe(true);
  expect(done.progress).not.toHaveProperty("error");
  expect(await steps()).toEqual(["pull done", "install done", "reinstall done"]);
  expect(existsSync(join(corvi.root(), "new.txt"))).toBe(true);
  expect(await ran()).toEqual([".|install", ".|run app:install"]);

  await corvi.restart();
  const after = await status();
  expect(after.restartPending).toBe(false);
  expect(after.progress).toEqual(done.progress);
});

test("a step that fails stops it, and trying again goes on from there", async () => {
  await released("second.txt");
  await corvi.write("fail", "app:install");
  expect((await start()).status).toBe(202);
  const failed = await finished();
  expect(failed.progress!.error).toContain("no luck today");
  expect(failed.restartPending).toBe(false);
  expect(await steps()).toEqual(["pull done", "install done", "reinstall failed"]);
  await rm(join(corvi.root(), "fail"));
  await ran();
  expect((await start()).status).toBe(202);
  await until(async () => (await status()).restartPending, true);
  expect(await ran()).toEqual([".|run app:install"]);
  expect((await start()).status).toBe(200);
});

test("an update the server's end cut off is not running any more", async () => {
  await released("third.txt");
  await hold();
  expect((await start()).status).toBe(202);
  await until(stands, { steps: ["pull done", "install running", "reinstall waiting"], error: "" });
  await corvi.restart();
  await letGo();
  const { progress } = await status();
  expect(progress).toMatchObject({ finishedAt: expect.any(String), error: expect.any(String) });
  expect(await steps()).toEqual(["pull done", "install failed", "reinstall waiting"]);
  expect((await start()).status).toBe(202);
  await until(async () => (await status()).restartPending, true);
  await ran();
});

test("the app is installed from another worktree of its repository, and from nowhere else", async () => {
  const other = join(corvi.root(), "other");
  await git(corvi.root(), "worktree", "add", "--quiet", "-b", "other", other);
  expect((await status()).worktrees).toMatchObject([
    { path: corvi.root(), main: true, current: true },
    { path: other, branch: "other", main: false, current: false },
  ]);
  for (const path of [join(corvi.root(), "repositories/app"), "/", "other/apps"])
    expect((await api.post("/api/app/update/install", { path })).status).toBe(400);
  const started = await api.post("/api/app/update/install", { path: other });
  expect(started.status).toBe(202);
  expect(started.body.installingWorktree).toBe(other);
  await finished();
  expect(await steps()).toEqual(["install done", "reinstall done"]);
  expect(await ran()).toEqual(["./other|install", "./other|run app:install"]);
});

test("another worktree is tried beside the app, which is not touched", async () => {
  const other = join(corvi.root(), "other");
  const attempt = (path: string): Promise<Answer> => api.post("/api/app/update/try", { path });
  const trial = async (): Promise<object | undefined> => (await api.get("/api/app/update")).body.trial;
  const before = await status();
  for (const path of [join(corvi.root(), "repositories/app"), "/", "other"])
    expect((await attempt(path)).status).toBe(400);
  // One from before there was anything to try it with.
  const refused = await attempt(other);
  expect(refused.status).toBe(400);
  expect(refused.body.error).toContain("app:try");
  expect(await trial()).toBeUndefined();
  await corvi.write("other/package.json", { scripts: { "app:try": "the stand-in does it" } });

  await hold();
  const started = await attempt(other);
  expect(started.status).toBe(202);
  expect(started.body.trial).toEqual({ path: other, state: "building" });
  expect((await start()).status).toBe(409);
  expect((await attempt(other)).status).toBe(409);
  await letGo();
  await until(trial, { path: other, state: "done" });
  expect(await ran()).toEqual(["./other|install", "./other|run app:try --build", "./other|run app:try"]);
  const { progress, restartPending } = await status();
  expect({ progress, restartPending }).toEqual({
    progress: before.progress,
    restartPending: before.restartPending,
  });

  await corvi.write("fail", "--build");
  expect((await attempt(other)).status).toBe(202);
  await until(trial, { path: other, state: "failed", reason: "no luck today" });
  await rm(join(corvi.root(), "fail"));
  await ran();
  expect((await attempt(other)).status).toBe(202);
  await until(trial, { path: other, state: "done" });
  await ran();
});

const phonesNow = async (): Promise<{ available: boolean; phones: object[]; install: object | null }> =>
  (await api.get("/api/android-app/phones")).body;
const offered = async (): Promise<string | undefined> => (await api.get("/api/android-app")).body.offer?.id;

test("with a phone paired, an update builds its app too, which it is offered after the restart", async () => {
  await pairDevice(api, "Phone");
  await released("fourth.txt");
  expect((await start()).status).toBe(202);
  await finished();
  expect((await steps()).at(-1)).toBe("android done");
  expect((await ran()).at(-1)).toContain("--offer");
  // This server still is the old version.
  expect(await offered()).toBeUndefined();
  await corvi.restart();
  expect(await offered()).toBe("new");

  // An app that cannot be built does not spoil the update, but there is none to offer.
  await released("fifth.txt");
  await corvi.write("fail", "--offer");
  expect((await start()).status).toBe(202);
  const done = await finished();
  expect(done).toMatchObject({ restartPending: true });
  expect(done.progress).not.toHaveProperty("error");
  expect(done.progress!.steps.at(-1)).toMatchObject({ id: "android", state: "failed" });
  expect(done.progress!.steps.at(-1)!.detail).toContain("no luck today");
  await rm(join(corvi.root(), "fail"));
  await corvi.restart();
  expect(await offered()).toBeUndefined();
  await ran();
});

test("the app is put on a phone that is connected and allows it", async () => {
  const phone = (serial: string, allowed: boolean): object => ({ serial, name: `Phone ${serial}`, allowed });
  await corvi.write("phones.json", [phone("one", true), phone("two", false)]);
  expect(await phonesNow()).toEqual({
    available: true,
    phones: [phone("one", true), phone("two", false)],
    install: null,
  });
  const install = (serial: string): Promise<Answer> => api.post("/api/android-app/install", { serial });
  for (const serial of ["two", "three", ""]) expect((await install(serial)).status).toBe(400);
  expect((await phonesNow()).install).toBeNull();

  const started = await install("one");
  expect(started.status).toBe(202);
  expect(started.body).toEqual({ serial: "one", state: "building" });
  await until(async () => (await phonesNow()).install, { serial: "one", state: "done" });
  const calls = await ran();
  expect(calls).toHaveLength(2);
  expect(calls[0]).toContain("--offer");
  expect(calls[1]).toContain("--install");
  expect(calls[1]).toContain("one");

  await corvi.write("fail", "--install");
  expect((await install("one")).status).toBe(202);
  await waitFor("the failure", async () => JSON.stringify(await phonesNow()).includes('"failed"'));
  expect((await phonesNow()).install).toEqual({
    serial: "one",
    state: "failed",
    reason: expect.stringContaining("no luck today"),
  });
  await rm(join(corvi.root(), "fail"));
});

test("nothing else is built while voice is set up", async () => {
  await hold();
  expect((await api.post("/api/voice/setup", {})).status).toBe(202);
  expect((await api.post("/api/app/update/install", { path: corvi.root() })).status).toBe(409);
  expect((await start()).status).toBe(409);
  await letGo();
  await until(async () => (await api.get("/api/voice")).body.setup?.state, "done");
  expect((await start()).status).toBe(200);
});
