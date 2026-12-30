/** `voice:setup` up to its network and its compilers: `fetch` is replaced before the script starts, and there are no tools to
 * build with. CI's job `voice` does build it, and has it hear a recording. */
import { beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempDir } from "@corvi/test-support/temp";

const root = join(import.meta.dir, "../../..");
let data: string;
let folder: string;

beforeEach(async () => {
  data = await testTempDir("voice-setup-");
  folder = join(data, "corvi", "voice");
});

/** What the script says, with `fetch` answering as that expression does. */
const setUp = async (
  args: readonly string[],
  answer = `new Response("not expected", { status: 500 })`,
): Promise<{ code: number; last: string }> => {
  const preload = join(data, "fetch.ts");
  await writeFile(preload, `globalThis.fetch = (async (url: string) => ${answer}) as typeof fetch;\n`);
  const script = Bun.spawn(
    [process.execPath, "--preload", preload, join(root, "scripts/voice-setup.ts"), ...args],
    {
      env: { HOME: data, XDG_DATA_HOME: data, PATH: join(data, "no-tools") },
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const [code, said] = await Promise.all([script.exited, new Response(script.stderr).text()]);
  return { code, last: said.trimEnd().split("\n").at(-1) ?? "" };
};
const read = (name: string): Promise<string> => readFile(join(folder, name), "utf8");

test("the model is downloaded by its name, which is written beside it", async () => {
  expect(await setUp(["--only", "model", "--model", "small"], "new Response(url)")).toEqual({
    code: 0,
    last: "",
  });
  expect(await read("model.bin")).toEndWith("/ggml-small.bin");
  expect(JSON.parse(await read("setup.json"))).toEqual({ model: "small" });
  // The other half was not asked for.
  expect((await readdir(folder)).toSorted()).toEqual(["model.bin", "setup.json"]);
});

test("a model that is here already is copied, and goes by the name of its file", async () => {
  const own = join(data, "my-own.bin");
  await writeFile(own, "mine");
  expect((await setUp(["--only", "model", "--model", own])).code).toBe(0);
  expect(await read("model.bin")).toBe("mine");
  expect(JSON.parse(await read("setup.json"))).toEqual({ model: "my-own.bin" });
});

test("a download that fails says why in its last line, and leaves the model that was there", async () => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "model.bin"), "the old one");
  const cases = [
    [`new Response("", { status: 404 })`, 'there is no model "base.en" to download (404)'],
    [`{ throw new Error("no network"); }`, "could not be downloaded: Error: no network"],
    [`new Response("half", { headers: { "content-length": "8" } })`, "stopped after 4 of 8 bytes"],
  ] as const;
  for (const [answer, why] of cases) {
    const failed = await setUp(["--only", "model"], answer.startsWith("{") ? `(() => ${answer})()` : answer);
    expect(failed.code).toBe(1);
    expect(failed.last).toStartWith("voice:setup: ");
    expect(failed.last).toContain(why);
    expect(await readdir(folder)).toEqual(["model.bin"]);
    expect(await read("model.bin")).toBe("the old one");
  }
});

test("a computer without the tools is told all that is missing, before anything is fetched", async () => {
  // What a setup that was cut off left does not stay to be measured.
  await Bun.write(join(folder, "model.bin.part"), "half");
  for (const args of [["--only", "program"], []]) {
    const failed = await setUp(args);
    expect(failed.code).toBe(1);
    expect(failed.last).toEndWith("not installed on this computer: git, cmake, clang, clang++");
  }
  expect(await readdir(folder)).toEqual([]);
});

test("half of it is the program or the model, and nothing else", async () => {
  expect(await setUp(["--only", "x"])).toEqual({
    code: 1,
    last: "voice:setup: --only takes program or model",
  });
  expect(existsSync(folder)).toBe(false);
});
