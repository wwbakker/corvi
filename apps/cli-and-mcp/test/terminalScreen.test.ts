import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";
import type { TerminalScreenDto } from "@corvi/contracts/api";

import { CLI_SURFACE } from "../src/command.ts";
import { MCP_SURFACE, toolDefinitions } from "../src/mcp/tools.ts";
import { operationNamed, perform, prepare } from "../src/operations/index.ts";
import { screenText } from "../src/operations/terminal.ts";
import type { Role } from "../src/change-context.ts";

/**
 * Reading a pane from the command line and the tools: what is asked of the server, how the answer
 * reads, and who is offered it. The server's answers are fixed here.
 */
const screen: TerminalScreenDto = {
  pane: "w-1",
  window: "w-1",
  cols: 100,
  rows: 30,
  scrollback: [],
  screen: ["$ make", "  ok"],
  scrollbackRows: 0,
};

/** Run an operation against a server that answers every request with `body`; answers the text and
 * the path asked for. */
const run = async (
  name: string,
  raw: unknown,
  body: unknown,
  role: Role = { role: "change", changeId: "c-1" },
): Promise<{ readonly human: string; readonly asked: string }> => {
  let asked = "";
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input) => {
      const url = new URL(input);
      asked = `${url.pathname}${url.search}`;
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    },
  });
  const op = operationNamed(name);
  const context = { client, role, env: {}, cwd: "/", surface: MCP_SURFACE, rediscover: async () => {} };
  const { human } = await perform(op, context, prepare(op, raw, MCP_SURFACE));
  return { human, asked };
};

test("each read asks its own route, with the window and the lines it was given", async () => {
  expect((await run("terminal.screen", {}, screen)).asked).toBe("/api/changes/c-1/terminal/screen");
  expect((await run("terminal.screen", { window: "w-1", lines: 50 }, screen)).asked).toBe(
    "/api/changes/c-1/terminal/screen?window=w-1&lines=50",
  );
  expect((await run("terminal.screen", { pane: "w-2" }, screen)).asked).toBe(
    "/api/changes/c-1/terminal/screen?pane=w-2",
  );
  expect((await run("subagent.screen", { id: "rev-1", lines: 5 }, screen)).asked).toBe(
    "/api/changes/c-1/subagents/rev-1/screen?lines=5",
  );
  expect(
    (await run("orchestrator.screen", { workspace: "work", project: "p", lines: 5 }, screen)).asked,
  ).toBe("/api/orchestrator/pane/screen?workspace=work&project=p&lines=5");
});

test("lines past the limit are refused before a server is asked", () => {
  for (const lines of [-1, 1.5, 1001]) {
    expect(() => prepare(operationNamed("terminal.screen"), { lines }, CLI_SURFACE)).toThrow(
      /needs --lines: .*0 to 1000/,
    );
  }
});

test("a window and a pane are not named together", () => {
  expect(() =>
    prepare(operationNamed("terminal.screen"), { window: "w-1", pane: "w-2" }, CLI_SURFACE),
  ).toThrow("give --window or --pane, not both");
});

test("a screen reads as its rows, under a line that says which pane it is", () => {
  expect(screenText(screen)).toBe("window w-1 (100x30)\n$ make\n  ok");
  expect(screenText({ ...screen, pane: "w-2", scrollback: ["above"], scrollbackRows: 4 })).toBe(
    "window w-1 pane w-2 (100x30, 3 more rows above)\nabove\n$ make\n  ok",
  );
  expect(screenText({ ...screen, screen: [] })).toBe("window w-1 (100x30)\n(the screen is empty)");
});

test("an ended pane says when and how it ended", () => {
  const at = "2026-12-10T10:00:00.000Z";
  // The host reports signal 0 for a session that ended by itself.
  expect(screenText({ ...screen, ended: { at, exitCode: 1, signal: 0 } })).toStartWith(
    `window w-1 (100x30), ended at ${at} (exit code 1): its last screen\n`,
  );
  expect(screenText({ ...screen, ended: { exitCode: 0, signal: 1 } })).toStartWith(
    "window w-1 (100x30), ended (signal 1): its last screen\n",
  );
});

test("list prints each window's id, and the panes of a split one", async () => {
  const window = {
    index: 0,
    id: "w-1",
    label: "corvi",
    detail: "zsh",
    attention: false,
    active: true,
    activity: false,
    panes: ["w-1"],
    activePane: "w-1",
  };
  const split = { ...window, id: "w-2", label: "web", active: false, panes: ["w-2", "w-3"] };
  expect((await run("terminal.list", {}, [window, split])).human).toBe(
    "w-1\tcorvi\tzsh\tactive\nw-2\tweb\tzsh\tpanes w-2,w-3",
  );
  expect((await run("terminal.list", {}, [])).human).toBe("no terminal windows");
});

test("a change's pane is offered the reads as tools; the orchestrator's is not", () => {
  const offered = (role: Role): string[] =>
    toolDefinitions(role).flatMap((tool) => [...tool.operations.values()].map((op) => op.name));
  const change = offered({ role: "change", changeId: "c-1" });
  expect(change).toContain("terminal.list");
  expect(change).toContain("terminal.screen");
  expect(change).toContain("subagent.screen");
  const orchestrator = offered({ role: "orchestrator", workspace: "work", project: "p" });
  expect(orchestrator.filter((name) => name.endsWith(".screen"))).toEqual([]);
});
