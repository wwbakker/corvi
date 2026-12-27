/** A project's terminals over a running server: the same row of tabs and splits as a change's, in the
 * project's folder. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import type { TerminalScreenDto, TerminalWindowDto } from "@corvi/contracts/api";
import type { HarnessProfileListResponseDto } from "@corvi/contracts/harness-profiles";
import type { EventLogPageDto, NoticeDto } from "@corvi/contracts/event-log";
import type { ProjectDetailDto } from "@corvi/contracts/projects";

import { ensureHost } from "@corvi/terminal-host/node/host-client";
import { runSh, startTestServer, stopTestServer, testTempDir, waitFor } from "./helpers.ts";

let tmp: string;
let server: ReturnType<typeof Bun.spawn>;
let url: string;
let project: ProjectDetailDto;

const send = (method: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${url}${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
const at = (under: string): string => `/api/projects/${project.id}/${under}`;
const WINDOWS = "terminal/windows";
const act = async (body: object): Promise<TerminalWindowDto[]> => {
  const response = await send("POST", at(WINDOWS), body);
  expect(response.status).toBe(200);
  return (await response.json()) as TerminalWindowDto[];
};
const errorOf = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: string }).error;
const archive = async (archived: boolean): Promise<Response> => {
  const { revision } = (await (await send("GET", `/api/projects/${project.id}`)).json()) as ProjectDetailDto;
  return send("PATCH", `/api/projects/${project.id}`, { revision, archived });
};

beforeAll(async () => {
  tmp = await testTempDir("project-terminals");
  ({ server, url } = await startTestServer(tmp));
  const created = await send("POST", "/api/projects", { title: "Long lived" });
  expect(created.status).toBe(201);
  project = (await created.json()) as ProjectDetailDto;
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("its windows open in its folder, split, take a name, move, and close", async () => {
  expect(await (await send("GET", at(WINDOWS))).json()).toEqual([]);
  const [first] = await act({ action: "new" });
  expect(first?.cwd).toBe(project.path);
  const named = await act({ action: "rename", window: first!.id, title: "Notes" });
  expect(named[0]?.label).toBe("Notes");
  const split = await act({ action: "split", window: first!.id });
  expect(split[0]?.panes).toHaveLength(2);

  const two = await act({ action: "new", directory: "change" });
  expect(two).toHaveLength(2);
  const order = two.map((window) => window.id);
  expect((await act({ action: "move", from: 0, to: 1 })).map((window) => window.id)).toEqual(order.reverse());

  // They are listed beside the changes' windows, under the project's own key.
  const all = (await (await send("GET", "/api/terminals")).json()) as Record<string, TerminalWindowDto[]>;
  expect(all[`project/default/${project.id}`]?.map((window) => window.id)).toEqual(order);

  // Its environment says whose pane it is, and names no change.
  const shell = two.find((window) => window.id !== first!.id)!;
  const { path } = (await (
    await fetch(`${url}${at("terminal/attachments")}?name=dropped.txt`, { method: "POST", body: "kept" })
  ).json()) as { path: string };
  expect(await readFile(path, "utf8")).toBe("kept");
  expect(path.startsWith(join(project.path, ".attachments"))).toBe(true);
  // What was dropped does not end up in the history Corvi keeps.
  expect((await runSh(["git", "status", "--porcelain"], project.path)).stdout.trim()).toBe("");

  const screen = (await (
    await send("GET", `${at("terminal/screen")}?window=${shell.id}`)
  ).json()) as TerminalScreenDto;
  expect(screen.window).toBe(shell.id);

  for (const window of order) await act({ action: "close", window });
  expect(await (await send("GET", at(WINDOWS))).json()).toEqual([]);

  // The log says whose terminals they were.
  const ofProject = async (kind: string): Promise<string[]> => {
    const { events } = (await (await send("GET", "/api/event-log")).json()) as EventLogPageDto;
    return events
      .filter((event) => event.kind === kind && event.workspace === "default" && event.project === project.id)
      .flatMap((event) => event.window ?? []);
  };
  for (const kind of ["terminal.opened", "terminal.ended"])
    await waitFor(`${kind} of both windows`, async () => {
      const windows = await ofProject(kind);
      return order.every((window) => windows.includes(window));
    });
}, 60_000);

test("its standing agent tells the user when it needs input, and not when a turn is done", async () => {
  const { client } = await ensureHost({
    socket: join(tmp, "state", "corvi", "host.sock"),
    checkout: process.cwd(),
    buildId: "dev",
  });
  const said: NoticeDto[] = [];
  const hangUp = new AbortController();
  const stream = fetch(`${url}/api/events`, { signal: hangUp.signal })
    .then(async (response) => {
      let text = "";
      for await (const part of response.body!.pipeThrough(new TextDecoderStream())) {
        const blocks = (text + part).split("\n\n");
        text = blocks.pop() ?? "";
        for (const block of blocks)
          if (block.includes("event: notify")) said.push(JSON.parse(block.split("data: ")[1]!) as NoticeDto);
      }
    })
    .catch(() => undefined);
  try {
    // As the standing agent's window is, without a harness to run in it.
    const id = "w-standing";
    await client.open(id, {
      cwd: project.path,
      command: ["/bin/sh"],
      cols: 80,
      rows: 24,
      metadata: {
        change: `project/default/${project.id}`,
        window: id,
        pane: id,
        agent: "pi",
        standing: "true",
      },
    });
    const { incarnation } = (await client.list()).find((session) => session.id === id)!;
    const report = async (body: object): Promise<void> => {
      const answer = await send("POST", "/api/terminals/status", {
        sessionId: id,
        incarnation,
        name: "pi",
        ...body,
      });
      expect(answer.status).toBe(200);
      // The watch looks by the clock, and nothing says that it has.
      await Bun.sleep(2500);
    };
    await report({ status: "working" });
    await report({ status: "waiting", reason: "done" });
    await report({ status: "working" });
    expect(said).toEqual([]);
    await report({ status: "waiting", reason: "input" });
    await waitFor("the notice", async () => said.length > 0);
    expect(said).toEqual([
      expect.objectContaining({
        kind: "agent.input",
        workspace: "default",
        project: project.id,
        window: id,
      }),
    ]);
    const { events } = (await (await send("GET", "/api/event-log")).json()) as EventLogPageDto;
    expect(events.find((event) => event.kind === "agent.input")).toMatchObject({
      project: project.id,
    });
    await client.kill(id);
  } finally {
    hangUp.abort();
    await stream;
  }
}, 60_000);

test("a pane's socket attaches to the window it has, and nothing else", async () => {
  const { url: socket } = (await (await send("GET", at("terminal"))).json()) as { url: string };
  expect(socket).toBe(`/api/projects/default/${project.id}/terminal/socket`);
  expect((await fetch(`${url}${socket}`)).status).toBe(404);

  const [window] = await act({ action: "new" });
  const seen: string[] = [];
  const ws = new WebSocket(`${url.replace("http", "ws")}${socket}?session=${window!.activePane}`);
  ws.binaryType = "arraybuffer";
  ws.onmessage = (event) =>
    void seen.push(
      typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data as ArrayBuffer),
    );
  await waitFor("the terminal's first output", async () => seen.length > 0);
  ws.close();
  await act({ action: "close", window: window!.id });
}, 60_000);

test("the panes of a project's change know the project's folder, and other changes' panes do not", async () => {
  const seen = async (id: string, project?: string): Promise<string> => {
    const made = await send("POST", "/api/changes", { id, state: "Ideation", workflow: "", project });
    expect(made.status).toBe(201);
    const { changeDir } = (await made.json()) as { changeDir: string };
    const opened = await send("POST", `/api/changes/${id}/terminal/windows`, { action: "new" });
    const [window] = (await opened.json()) as TerminalWindowDto[];
    const ws = new WebSocket(
      `${url.replace("http", "ws")}/api/changes/${id}/terminal/socket?session=${window!.activePane}`,
    );
    await new Promise((resolve) => ws.addEventListener("open", resolve));
    ws.send(
      new TextEncoder().encode(
        `echo "[$CORVI_CHANGE_PROJECT_DIR][$CORVI_PROJECT_ID]" > seen.tmp && mv seen.tmp seen\n`,
      ),
    );
    const file = join(changeDir, "seen");
    await waitFor("what the pane has", async () => existsSync(file));
    ws.close();
    return (await readFile(file, "utf8")).trim();
  };
  expect(await seen("T-IN", project.id)).toBe(`[${project.path}][]`);
  expect(await seen("T-OUT")).toBe("[][]");
}, 60_000);

test("a project with open terminals is not archived, and an archived one opens none", async () => {
  const [window] = await act({ action: "new" });
  const refused = await archive(true);
  expect(refused.status).toBe(409);
  expect(await errorOf(refused)).toContain("a terminal is open in this project");
  await act({ action: "close", window: window!.id });
  expect((await archive(true)).status).toBe(200);
  for (const [path, body] of [
    [WINDOWS, { action: "new" }],
    ["harness-window", { harnessProfile: "builtin:claude" }],
  ] as const) {
    const answer = await send("POST", at(path), body);
    expect(answer.status).toBe(400);
    expect(await errorOf(answer)).toContain("is archived");
  }
  expect((await archive(false)).status).toBe(200);
}, 60_000);

test("a harness opens on one of the workspace's profiles, and a path outside the project resumes nothing", async () => {
  const listed = (await (await send("GET", at("harness-profiles"))).json()) as HarnessProfileListResponseDto;
  expect(listed.harnessProfiles.map((profile) => profile.key)).toContain("builtin:claude");
  expect(listed.harnessProfiles.map((profile) => profile.key)).toContain(listed.selection.userDefault);
  expect(await (await send("GET", at("harness-sessions"))).json()).toEqual([]);
  const resumed = await send("POST", at("harness-window"), {
    harnessProfile: "builtin:claude",
    directory: tmp,
    resume: { harness: "claude", sessionId: "one" },
  });
  expect(resumed.status).toBe(400);
  expect(await errorOf(resumed)).toContain("inside the project");
  expect((await send("POST", "/api/projects/nope/terminal/windows", { action: "new" })).status).toBe(404);
}, 60_000);
