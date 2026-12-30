/** `bun run test` chooses the files, gives the run its own places, and says how it ended. */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";
import {
  askedOf,
  chosenOf,
  commandOf,
  countsOf,
  startsServer,
  testFiles,
} from "../../../scripts/test-run.ts";

const REPO = join(import.meta.dir, "../../..");
const SCRIPT = join(REPO, "scripts/test-run.ts");

test("a name chooses files, and the rest goes to bun test", () => {
  expect(askedOf(["./tests/server", "-t", "pairing", "feedback", "--bail"])).toEqual({
    names: ["tests/server", "feedback"],
    not: [],
    flags: ["-t", "pairing", "--bail"],
    repeat: 1,
  });
  expect(askedOf(["--repeat=5"])).toMatchObject({ names: [], flags: [], repeat: 5 });
  expect(askedOf(["--not=./apps/window", "--not=b"])).toMatchObject({
    names: [],
    not: ["apps/window", "b"],
    flags: [],
  });
  for (const wrong of ["--repeat", "--repeat=0", "--repeat=x", "--not", "--not="])
    expect(askedOf([wrong])).toBeString();
});

test("a name that no file has is refused", () => {
  const files = ["apps/one/test/a.test.ts", "tests/server/test/b.test.ts"];
  const chosen = (names: readonly string[], not: readonly string[] = []): readonly string[] | string =>
    chosenOf(files, { names, not });
  expect(chosen([])).toEqual(files);
  expect(chosen(["tests/server"])).toEqual(["tests/server/test/b.test.ts"]);
  expect(chosen(["tests/server", "tests/sever"])).toContain('"tests/sever"');
  expect(chosen([], ["tests/server"])).toEqual(["apps/one/test/a.test.ts"]);
  expect(chosen([], ["tests/sever"])).toContain('"tests/sever"');
  expect(chosen(["tests/server"], ["b.test"])).toBe("no test file is left to run");
});

test("every test of the repository is found, and none of a dependency", () => {
  const files = testFiles(REPO);
  expect(files).toContain("tests/scripts/test/test-run.test.ts");
  expect(files.some((file) => file.startsWith("tests/server/"))).toBe(true);
  expect(files.filter((file) => file.includes("node_modules"))).toEqual([]);
});

test("what starts corvi has it built beforehand", () => {
  const files = testFiles(REPO).filter(startsServer);
  expect(files).toContain("apps/window/test/window.test.ts");
  expect(files).toContain("tests/server/test/base.test.ts");
  expect(files).not.toContain("packages/blood/test/blood.test.ts");
});

test("each test file is in one of the parts that CI runs", () => {
  const { jobs } = Bun.YAML.parse(readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8")) as {
    readonly jobs: {
      readonly "test-part": {
        readonly strategy: { readonly matrix: { readonly include: readonly { readonly files: string }[] } };
      };
    };
  };
  const files = testFiles(REPO);
  const parts = jobs["test-part"].strategy.matrix.include.flatMap((part) => {
    const asked = askedOf(part.files.trim().split(/\s+/));
    return typeof asked === "string" ? asked : chosenOf(files, asked);
  });
  expect([...parts].sort()).toEqual([...files]);
});

// Else a file that is renamed fails the workflow only after the merge.
test("each name that the macOS workflow tests is of a test file", () => {
  const workflow = readFileSync(join(REPO, ".github/workflows/macos.yml"), "utf8");
  const runs = [...workflow.matchAll(/run: bun run test (.+)$/gm)].map(([, args = ""]) =>
    askedOf(args.split(" ")),
  );
  expect(runs.length).toBeGreaterThan(0);
  for (const asked of runs)
    expect(typeof asked === "string" ? asked : chosenOf(testFiles(REPO), asked)).toBeArray();
});

test("files run beside each other, or one by one where that is asked for", () => {
  const serial = process.env.CORVI_TEST_SERIAL;
  try {
    delete process.env.CORVI_TEST_SERIAL;
    expect(commandOf(["a.test.ts"], [], "r.xml")).toContain("--parallel");
    process.env.CORVI_TEST_SERIAL = "1";
    const command = commandOf(["a.test.ts"], ["--bail"], "r.xml");
    expect(command).toContain("--isolate");
    expect(command).not.toContain("--parallel");
    expect(command.slice(-2)).toEqual(["--bail", "./a.test.ts"]);
  } finally {
    if (serial === undefined) delete process.env.CORVI_TEST_SERIAL;
    else process.env.CORVI_TEST_SERIAL = serial;
  }
});

test("the counts are those of Bun's report", () => {
  expect(countsOf('<testsuites name="bun test" tests="9" failures="1" skipped="2" time="1">')).toBe(
    "1 failed, 6 passed, 2 skipped",
  );
  expect(countsOf('<testsuites name="bun test" tests="9" failures="0" skipped="0" time="1">')).toBe(
    "9 passed",
  );
  expect(countsOf("")).toBe("");
});

/** A repository with one test file, whose build of the host does nothing. */
const checkoutWith = async (body: string): Promise<string> => {
  const root = await testTempDir("test-run");
  const scripts = { "build:host": "true" };
  writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: [], scripts }));
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "test/one.test.ts"), `import { expect, test } from "bun:test";\n${body}\n`);
  return root;
};
const start = (root: string, ...args: readonly string[]): Bun.Subprocess<"ignore", "pipe", "pipe"> => {
  const { CORVI_TEST_RUN: _run, CORVI_TEST_RESULT_ROOT: _taken, ...env } = process.env;
  return Bun.spawn(["bun", SCRIPT, ...args], {
    cwd: root,
    env: {
      ...env,
      HOME: join(root, "home"),
      CORVI_CONFIG: "/nowhere/config.json",
      CORVI_CHANGE_ID: "of-a-pane",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
};
const result = (root: string): string =>
  existsSync(join(root, ".test-run-result"))
    ? readFileSync(join(root, ".test-run-result"), "utf8").replace(/^\S+ /, "").trim()
    : "";

test("a run has places of its own, which are gone after it, and its result is the last line and in a file", async () => {
  const root = await checkoutWith(`
    test("its own config", async () => {
      expect(process.env.CORVI_CHANGE_ID).toBeUndefined();
      expect(process.env.CORVI_CONFIG).toContain(process.env.CORVI_TEST_RUN!);
      await Bun.write(${JSON.stringify("saw")}, process.env.CORVI_CONFIG!);
    });
    test.skip("later", () => {});`);
  const run = start(root);
  const said = await new Response(run.stdout).text();
  expect(await run.exited).toBe(0);
  expect(said.trimEnd()).toEndWith("scripts/test-run.ts: passed");
  expect(result(root)).toBe("passed: 1 passed, 1 skipped");
  const config = readFileSync(join(root, "saw"), "utf8");
  expect(existsSync(join(config, ".."))).toBe(false);
}, 60_000);

test("a failure has its exit code and its counts, and ends the repeating", async () => {
  const root = await checkoutWith(`
    test("the second time", async () => {
      const before = await Bun.file("times").text().catch(() => "");
      await Bun.write("times", before + "x");
      expect(before).toBe("");
    });`);
  const run = start(root, "--repeat=5");
  const said = await new Response(run.stdout).text();
  expect(await run.exited).toBe(1);
  expect(said.trimEnd()).toEndWith("scripts/test-run.ts: FAILED (exit 1)");
  expect(result(root)).toBe("FAILED (exit 1): 1 failed, 0 passed");
  expect(readFileSync(join(root, "times"), "utf8")).toBe("xx");
}, 60_000);

test("one that is interrupted says that it did not finish", async () => {
  const root = await checkoutWith(
    `test("long", async () => { await Bun.write("up", ""); await Bun.sleep(40_000); });`,
  );
  const run = start(root);
  await waitFor("the test", async () => existsSync(join(root, "up")), 20_000);
  expect(result(root)).toBe("running");
  run.kill("SIGINT");
  expect(await run.exited).toBe(130);
  expect(result(root)).toBe("did not finish");
}, 60_000);

test("it runs nowhere but in the root of a repository", async () => {
  const run = start(await testTempDir("test-run-nowhere"));
  expect(await run.exited).toBe(2);
  expect(await new Response(run.stderr).text()).toContain("root of the repository");
});
