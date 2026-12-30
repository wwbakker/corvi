/** Setting up speech to text, for Settings and for a phone. `bun` is a stand-in that puts the files in place as the real
 * script does; what that builds and downloads is tested with the script (`tests/scripts`) and by CI's job `voice`. */
import { beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { standIn } from "../src/programs.ts";
import { suite } from "../src/suite.ts";

const SCRIPT = "scripts/voice-setup.ts";
const FOLDER = "data/corvi/voice";
const corvi = suite("suite-voice", {
  before: async (root) => {
    await Bun.write(join(root, SCRIPT), "throw new Error('never run');\n");
    await script(root);
  },
});
const { api } = corvi;
const SPEECH = "/api/voice/socket";
const at = (...path: string[]): string => join(corvi.root(), ...path);

/** A file `hold-program` or `hold-model` keeps that half busy, and `fail` makes the next one fail. */
function script(root: string): Promise<void> {
  return standIn(
    root,
    "bun",
    `echo "$*" >> '${root}/bun.calls'
[ "$1" = ${SCRIPT} ] || { echo "not expected: $*" >&2; exit 1; }
folder='${root}/${FOLDER}'; mkdir -p "$folder"
[ "$3" = model ] && head -c 73982106 /dev/zero > "$folder/model.bin.part"
if [ -e '${root}/fail' ]; then echo "a compiler says much" >&2; echo "voice:setup: no luck today" >&2; exit 1; fi
if [ -e '${root}/'"hold-$3" ]; then sleep 600 & echo $! >> '${root}/held.pids'; fi
while [ -e '${root}/'"hold-$3" ]; do sleep 0.05; done
[ -z "$!" ] || kill $!
case "$3" in
  program) printf '#!/bin/sh\\nexec cat >/dev/null\\n' > "$folder/whisper-stream"; chmod +x "$folder/whisper-stream" ;;
  model) mv "$folder/model.bin.part" "$folder/model.bin"; printf '{"model":"%s"}' "$5" > "$folder/setup.json" ;;
esac`,
  );
}
const calls = async (): Promise<string[]> =>
  (await readFile(at("bun.calls"), "utf8").catch(() => "")).split("\n").filter((line) => line !== "");
const state = async (): Promise<Answer["body"]> => (await api.get("/api/voice")).body;
const setupState = async (): Promise<string | undefined> => (await state()).setup?.state;
const setUp = (body: object = {}): Promise<Answer> => api.post("/api/voice/setup", body);
const isGone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

beforeEach(async () => {
  for (const file of ["hold-program", "hold-model", "fail", "bun.calls", "held.pids", FOLDER])
    await rm(at(file), { recursive: true, force: true });
});

test("a Corvi without its checkout says that it cannot set voice up, and does not try", async () => {
  await rm(at(SCRIPT));
  expect(await state()).toMatchObject({ ready: false, obstacle: expect.any(String), setup: null });
  expect((await setUp()).status).toBe(400);
  expect(await calls()).toEqual([]);
  await corvi.write(SCRIPT, "throw new Error('never run');\n");
  expect(await state()).not.toHaveProperty("obstacle");
});

test("voice is set up in two steps, which everyone is told of, and is then ready", async () => {
  await corvi.write("hold-program", "");
  await corvi.write("hold-model", "");
  const refused = await api.get(SPEECH);
  expect(refused).toMatchObject({
    status: 409,
    body: { reason: "voice-not-set-up", error: expect.any(String) },
  });

  const stream = await corvi.events();
  const told = (after: number): Promise<unknown> => stream.next(({ event }) => event === "voice", after);
  const begun = await setUp();
  expect(begun.status).toBe(202);
  expect(begun.body).toMatchObject({ ready: false, setup: { model: "base.en", state: "building" } });
  await told(0);

  let heard = stream.received.length;
  await rm(at("hold-program"));
  await told(heard);
  await until(async () => (await state()).setup, { model: "base.en", state: "downloading", percent: 49 });

  heard = stream.received.length;
  await rm(at("hold-model"));
  await told(heard);
  await until(setupState, "done");
  expect(await state()).toMatchObject({ ready: true, model: "base.en" });
  // It listens now, to a client that asks for a WebSocket.
  expect((await api.get(SPEECH)).status).toBe(400);
  expect(await calls()).toEqual([
    `${SCRIPT} --only program --model base.en`,
    `${SCRIPT} --only model --model base.en`,
  ]);
});

test("asked twice, the second joins the first, and another model waits its turn", async () => {
  await corvi.write("hold-program", "");
  expect((await setUp({ model: "small" })).status).toBe(202);
  for (const same of [{}, { model: "small" }]) {
    const joined = await setUp(same);
    expect(joined.status).toBe(200);
    expect(joined.body.setup).toMatchObject({ model: "small", state: "building" });
  }
  const other = await setUp({ model: "base" });
  expect(other.status).toBe(409);
  expect(other.body.error).toContain("small");
  await rm(at("hold-program"));
  await until(setupState, "done");
  expect(await calls()).toHaveLength(2);

  // Without a model it is the one that is there.
  expect((await setUp()).body.setup.model).toBe("small");
  await until(setupState, "done");
  expect((await setUp({ model: "base" })).status).toBe(202);
  await until(async () => (await state()).model, "base");
});

test("only a model that is offered is taken", async () => {
  const { models } = await state();
  expect(models.map(({ name }: { name: string }) => name)).toEqual(["base.en", "small.en", "base", "small"]);
  for (const model of ["large", "/etc/passwd.bin", "--only", "../x"])
    expect([model, (await setUp({ model })).status]).toEqual([model, 400]);
  expect((await setUp({ model: 1 })).status).toBe(400);
  expect(await calls()).toEqual([]);
});

test("a setup that fails says why, and can be tried again", async () => {
  await corvi.write("fail", "");
  expect((await setUp()).status).toBe(202);
  await until(async () => (await state()).setup, {
    model: "base.en",
    state: "failed",
    reason: "no luck today",
  });
  expect((await state()).ready).toBe(false);
  // Nothing is downloaded for a program that is not there.
  expect(await calls()).toHaveLength(1);
  await rm(at("fail"));
  expect((await setUp()).status).toBe(202);
  await until(async () => (await state()).ready, true);
});

test("a server that stops halfway ends the setup, and the next one can begin it again", async () => {
  await corvi.write("hold-program", "");
  expect((await setUp()).status).toBe(202);
  const pids = async (): Promise<number[]> =>
    (await readFile(at("held.pids"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number);
  await waitFor("the setup to run", async () => (await pids()).length === 1);
  const [held] = await pids();
  await corvi.restart();
  // Also what the script had started.
  await waitFor("it to be cut off", () => Promise.resolve(isGone(held!)));
  expect(await state()).toMatchObject({ ready: false, setup: null });
  expect(existsSync(at(FOLDER, "whisper-stream"))).toBe(false);

  await rm(at("hold-program"));
  expect((await setUp()).status).toBe(202);
  await until(async () => (await state()).ready, true);
});
