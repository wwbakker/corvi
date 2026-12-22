import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { AskedProgram, AskedState, AwayState } from "@corvi/agents/harnesses";
import { attempt } from "@corvi/agents/node";
import { testTempDir } from "@corvi/test-support/temp";
import { opencode } from "../src/node/index.ts";

/** Two opencodes, each with a home of its own: the installed program, never the user's state. */
const installed = Bun.which("opencode") !== null;

let tmp: string;
beforeEach(async () => {
  tmp = await realpath(await testTempDir("opencode-away"));
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

const state = async (): Promise<AwayState> => {
  const away = await Effect.runPromise(opencode.stateAway({}, "/home/me"));
  if (away === "none") throw new Error("opencode has a state to take");
  return away;
};
const asked = async (): Promise<AskedState> => {
  const { sessions } = await state();
  if (sessions.kind !== "asked") throw new Error("opencode is asked for its sessions");
  return sessions;
};

test("an MCP server that runs a file of this machine is named", async () => {
  const config = join(tmp, ".config", "opencode");
  await mkdir(config, { recursive: true });
  await writeFile(
    join(config, "opencode.jsonc"),
    `{
      // Mine.
      "mcp": {
        "notes": { "type": "local", "command": ["node", "${tmp}/notes/server.js"] }, // At the end of a line.
        "docs": { "type": "local", "command": ["npx", "-y", "https://example.test/docs"], },
      },
    }`,
  );
  const away = await Effect.runPromise(opencode.stateAway({}, tmp));
  expect(away === "none" ? away : away.notCarried).toEqual([
    `the MCP server notes, which runs ${tmp}/notes/server.js`,
  ]);
});

const machine = (name: string, refuse: (args: readonly string[]) => boolean = () => false): AskedProgram => ({
  run: (args, options = {}) =>
    attempt("opencode", async () => {
      if (refuse(args)) throw new Error("refused by the test");
      const home = join(tmp, name);
      await mkdir(home, { recursive: true });
      return new Promise<string>((resolve, reject) => {
        const child = execFile(
          "opencode",
          [...args],
          { cwd: home, env: { PATH: process.env.PATH, HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1" } },
          (error, stdout, stderr) =>
            error === null ? resolve(stdout) : reject(new Error(`${args.join(" ")}: ${stderr}`)),
        );
        child.stdin?.end(options.stdin ?? "");
      });
    }),
  makeDirectory: (path) => Effect.asVoid(attempt("mkdir", () => mkdir(path, { recursive: true }))),
  withFile: (content, use) =>
    Effect.flatMap(
      attempt("file", async () => {
        const path = join(tmp, `${crypto.randomUUID()}.json`);
        await writeFile(path, content);
        return path;
      }),
      use,
    ),
});

type Listed = { id: string; parentID?: string; title: string; location: { directory: string } };

const sessionsOf = async (program: AskedProgram): Promise<readonly Listed[]> => {
  const text = await Effect.runPromise(program.run(["api", "--standalone", "GET", "/api/session?limit=100"]));
  return (JSON.parse(text) as { data: Listed[] }).data;
};

const make = async (
  program: AskedProgram,
  title: string,
  directory: string,
  parentID?: string,
): Promise<string> => {
  await mkdir(directory, { recursive: true });
  const text = await Effect.runPromise(
    program.run([
      "api",
      "--standalone",
      "session.create",
      "--data",
      JSON.stringify({ title, location: { directory }, ...(parentID === undefined ? {} : { parentID }) }),
    ]),
  );
  return (JSON.parse(text) as { data: { id: string } }).data.id;
};

const rename = (program: AskedProgram, id: string, title: string): Promise<string> =>
  Effect.runPromise(
    program.run(["api", "--standalone", "PATCH", `/api/session/${id}`, "--data", JSON.stringify({ title })]),
  );

test("opencode is pointed at its configuration and its database, and at nothing every program reads", async () => {
  const away = await state();
  expect(away.variables("/w/s")).toEqual({
    OPENCODE_CONFIG_DIR: "/w/s/config",
    OPENCODE_DB: "/w/s/opencode.db",
  });
  // The database holds every session it ever had, and the login: it is never copied.
  expect(away.carried.map((entry) => entry.from)).toEqual(["/home/me/.config/opencode"]);
});

test.skipIf(!installed)(
  "a login is made the other machine's, and a renewed one replaces it",
  async () => {
    const login = await asked();
    const [here, there] = [machine("here"), machine("there")];
    expect(await Effect.runPromise(login.readLogin(here))).toBeUndefined();
    const key = (value: string): string =>
      JSON.stringify([
        {
          id: "cred_made_up",
          integrationID: "anthropic",
          label: "made up",
          active: true,
          value: { type: "key", key: value },
        },
      ]);
    await Effect.runPromise(login.writeLogin(here, key("first")));
    const first = await Effect.runPromise(login.readLogin(here));
    expect(first).toContain('"first"');
    expect(login.renews(first!)).toBe(false);
    await Effect.runPromise(login.writeLogin(there, first!));
    expect(await Effect.runPromise(login.readLogin(there))).toBe(first);

    await Effect.runPromise(login.writeLogin(there, key("second")));
    expect(await Effect.runPromise(login.readLogin(there))).toContain('"second"');
    // One that cannot be put in place leaves the one that was there.
    let imports = 0;
    const failing = machine("there", (args) => args[1] === "import" && ++imports === 1);
    await expect(Effect.runPromise(login.writeLogin(failing, key("third")))).rejects.toThrow();
    expect(await Effect.runPromise(login.readLogin(there))).toContain('"second"');
  },
  120_000,
);

test.skipIf(!installed)(
  "the change's sessions go with their children and come back as they were left, and nothing else does",
  async () => {
    const { copySessions } = await asked();
    const [here, there] = [machine("here"), machine("there")];
    const [changeHere, changeThere] = [join(tmp, "changes", "P-1"), join(tmp, "worker", "P-1")];
    const top = await make(here, "top", join(changeHere, "app"));
    const child = await make(here, "child", join(changeHere, "app"), top);
    await make(here, "neighbour", join(tmp, "changes", "P-10"));
    const go = copySessions({
      from: { program: here, directories: [changeHere] },
      to: { program: there, directory: changeThere },
    });
    expect(await Effect.runPromise(go)).toBe(2);
    const gone = await sessionsOf(there);
    expect(gone.map((one) => [one.id, one.parentID, one.location.directory]).sort()).toEqual(
      [
        [top, undefined, join(changeThere, "app")],
        [child, top, join(changeThere, "app")],
      ].sort(),
    );
    // What is the same on both is left alone.
    expect(await Effect.runPromise(go)).toBe(0);

    await rename(there, top, "top, gone on with");
    await make(there, "made there", changeThere);
    const back = (program: AskedProgram): ReturnType<AskedState["copySessions"]> =>
      copySessions({
        from: { program: there, directories: [changeThere] },
        to: { program, directory: changeHere },
      });
    // A return that fails halfway leaves the conversation that was here.
    let imports = 0;
    const failing = machine("here", (args) => args[1] === "import" && ++imports === 1);
    await expect(Effect.runPromise(back(failing))).rejects.toThrow();
    expect((await sessionsOf(here)).map((one) => one.title).sort()).toContain("child");
    expect((await sessionsOf(here)).find((one) => one.id === top)).toMatchObject({
      location: { directory: join(changeHere, "app") },
    });

    await Effect.runPromise(back(here));
    const returned = await sessionsOf(here);
    expect(returned.map((one) => one.title).sort()).toEqual(
      ["child", "made there", "neighbour", "top, gone on with"].sort(),
    );
    expect(returned.find((one) => one.id === child)).toMatchObject({ parentID: top });
    expect(returned.find((one) => one.title === "made there")?.location.directory).toBe(changeHere);
  },
  240_000,
);

test.skipIf(!installed)(
  "a session keeps its parent and its children that ran outside the change",
  async () => {
    const { copySessions } = await asked();
    const [here, there] = [machine("here"), machine("there")];
    const [changeHere, changeThere] = [join(tmp, "changes", "P-1"), join(tmp, "worker", "P-1")];
    const outside = join(tmp, "elsewhere");
    const parent = await make(here, "parent", outside);
    // opencode makes a child where its parent is; one that was moved since is put there by an import.
    const middle = await make(here, "middle", outside, parent);
    expect((await sessionsOf(here)).map((one) => one.location.directory)).toEqual([outside, outside]);
    const text = await Effect.runPromise(here.run(["session", "export", middle, "--standalone"]));
    await Effect.runPromise(here.run(["session", "delete", middle, "--standalone"]));
    await mkdir(changeHere, { recursive: true });
    await Effect.runPromise(
      here.withFile(text, (path) =>
        here.run(["session", "import", path, "--directory", changeHere, "--standalone"]),
      ),
    );
    const child = await make(here, "child", outside, middle);
    const moved = await Effect.runPromise(here.run(["session", "export", child, "--standalone"]));
    await Effect.runPromise(here.run(["session", "delete", child, "--standalone"]));
    await Effect.runPromise(
      here.withFile(moved, (path) =>
        here.run(["session", "import", path, "--directory", outside, "--standalone"]),
      ),
    );
    await Effect.runPromise(
      copySessions({
        from: { program: here, directories: [changeHere] },
        to: { program: there, directory: changeThere },
      }),
    );
    expect((await sessionsOf(there)).map((one) => [one.id, one.parentID])).toEqual([[middle, undefined]]);
    const back = copySessions({
      from: { program: there, directories: [changeThere] },
      to: { program: here, directory: changeHere },
    });
    // Unchanged there: nothing to do here.
    expect(await Effect.runPromise(back)).toBe(0);
    await rename(there, middle, "middle, gone on with");
    expect(await Effect.runPromise(back)).toBe(1);
    const found = new Map((await sessionsOf(here)).map((one) => [one.id, one]));
    expect(found.get(middle)).toMatchObject({ title: "middle, gone on with", parentID: parent });
    expect(found.get(child)).toMatchObject({ parentID: middle, location: { directory: outside } });
    expect(found.has(parent)).toBe(true);
  },
  240_000,
);
