/**
 * The operation table's own rules: names are unique, every CLI command is in it, the
 * integrations' protocol is never offered to a model, and each operation's rules are worded with
 * the caller's own parameter names.
 */
import { expect, test } from "bun:test";

import { QUESTION_HEADER_LENGTH } from "@corvi/contracts/questions";

import { parseArgs } from "../src/args.ts";
import {
  CLI_SURFACE,
  commandFor,
  flagNames,
  GLOBAL_SWITCHES,
  GLOBAL_VALUE_FLAGS,
  TEXT_FLAG,
} from "../src/command.ts";
import { EXIT } from "../src/errors.ts";
import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { COMMANDS, GROUP_HELP } from "../src/help.ts";
import { run } from "../src/main.ts";
import { OPERATIONS, operationNamed, parameterSpecs, prepare } from "../src/operations/index.ts";

test("operation names and CLI paths are unique", () => {
  const names = OPERATIONS.map((op) => op.name);
  expect(new Set(names).size).toBe(names.length);
  const paths = OPERATIONS.map((op) => op.cliPath.join(" "));
  expect(new Set(paths).size).toBe(paths.length);
});

test("every operation's group is a help group", () => {
  for (const op of OPERATIONS)
    expect({ op: op.name, group: Object.hasOwn(COMMANDS, op.cliPath[0] ?? "") }).toEqual({
      op: op.name,
      group: true,
    });
});

test("every CLI command is an operation", () => {
  const groups = new Set(OPERATIONS.map((op) => op.cliPath[0]));
  for (const [group, commands] of Object.entries(COMMANDS)) {
    if (group === "status") {
      expect(groups.has("status")).toBe(true);
      continue;
    }
    for (const command of commands) {
      const covered = OPERATIONS.some((op) => op.cliPath[0] === group && op.cliPath[1] === command);
      expect({ group, command, covered }).toEqual({ group, command, covered: true });
    }
  }
});

test("the integrations' protocol is integration-only: status, inbox next, subagent next and turn", () => {
  const integration = OPERATIONS.filter((op) => op.audience === "integration").map((op) => op.name);
  expect(integration.toSorted()).toEqual(["inbox.next", "status", "subagent.next", "subagent.turn"]);
});

test("a number out of range is named, so it does not read as one left out", () => {
  const awaiting = operationNamed("subagent.await");
  expect(() => prepare(awaiting, { waitSeconds: 3000 }, CLI_SURFACE)).toThrow(
    /needs --wait-seconds: .*0 to 1800.*\(got 3000\)$/,
  );
});

test("a rule is worded with the surface's parameter names, and is usage", () => {
  const add = operationNamed("change.repository.add");
  const raw = { path: "/repo", branch: "existing" };
  expect(() => prepare(add, raw, CLI_SURFACE)).toThrow("--branch existing needs --branch-name <name>");
  expect(() => prepare(add, raw, MCP_SURFACE)).toThrow("branch existing needs branchName <name>");
  try {
    prepare(add, raw, CLI_SURFACE);
  } catch (error) {
    expect((error as { exitCode?: number }).exitCode).toBe(EXIT.usage);
  }
});

test("parameters the schema refuses are usage, naming the operation", () => {
  const phase = operationNamed("change.phase");
  expect(() => prepare(phase, { phase: "Completed" }, CLI_SURFACE)).toThrow(
    "change phase needs <phase>: the phase to move to: Ideation",
  );
  expect(prepare(phase, { phase: "Blocked" }, CLI_SURFACE)).toEqual({ phase: "Blocked" });
  // A tool call names the operation as the tool does.
  expect(() => prepare(operationNamed("change.repository.add"), {}, MCP_SURFACE)).toThrow(
    "change repository.add needs path:",
  );
});

test("each surface spells messages and next steps its own way", () => {
  const add = operationNamed("change.repository.add");
  expect(CLI_SURFACE.invocation(add, { path: "<path>", change: "P-1" })).toBe(
    "corvi change repository add <path> --change P-1",
  );
  expect(MCP_SURFACE.invocation(add, { path: "<path>", change: "P-1" })).toBe(
    'change {"operation":"repository.add","path":"<path>","change":"P-1"}',
  );
  expect(CLI_SURFACE.enabled("force")).toBe("--force");
  expect(MCP_SURFACE.enabled("force")).toBe("force: true");
  // A call's values keep their types: a list is every word of it (a positional's words, or its
  // flag once per value), a switch is given only when it is on, a number is itself.
  const wait = operationNamed("subagent.await");
  const params = { ids: ["rev-1", "rev-2"], all: true, any: false, waitSeconds: 60 };
  expect(CLI_SURFACE.invocation(wait, params)).toBe(
    "corvi subagent await rev-1 rev-2 --all --wait-seconds 60",
  );
  expect(MCP_SURFACE.invocation(wait, params)).toBe(
    'subagent {"operation":"await","ids":["rev-1","rev-2"],"all":true,"any":false,"waitSeconds":60}',
  );
});

test("a positional parameter may be given as its flag, as the MCP tools name it", () => {
  const byFlag = commandFor(
    parseArgs(["workflow", "done", "--outcome", "changes-requested", "--note", "fix it"]),
  );
  expect(byFlag.operation.name).toBe("workflow.done");
  expect(byFlag.raw).toEqual({ outcome: "changes-requested", note: "fix it" });
  const positional = commandFor(parseArgs(["workflow", "done", "approved"]));
  expect(positional.raw).toEqual({ outcome: "approved" });
  // The flag sets it, so a word left over is not taken for it, but for the next positional.
  const noted = commandFor(parseArgs(["workflow", "done", "--outcome", "approved", "fine"]));
  expect(noted.raw).toEqual({ outcome: "approved", note: "fine" });
  expect(() => commandFor(parseArgs(["workflow", "jump", "--step", "plan", "extra"]))).toThrow(
    "takes no more arguments: extra",
  );
});

test("workflow done takes its note after the outcome, or by its flag, and nothing more", () => {
  const raw = (...argv: readonly string[]): unknown =>
    commandFor(parseArgs(["workflow", "done", ...argv])).raw;
  expect(raw("changes-requested", "Fix: the race")).toEqual({
    outcome: "changes-requested",
    note: "Fix: the race",
  });
  expect(raw("changes-requested", "--note", "Fix it")).toEqual({
    outcome: "changes-requested",
    note: "Fix it",
  });
  expect(() => raw("changes-requested", "Fix", "it")).toThrow("takes no more arguments: it");
  expect(() => raw("changes-requested", "extra", "--note", "Fix it")).toThrow(
    "takes no more arguments: extra",
  );
});

test("send takes --prompt as its text, as create spells its message", () => {
  const sent = commandFor(parseArgs(["subagent", "send", "rev-1", "--prompt", "Look again"]));
  expect(sent.operation.name).toBe("subagent.send");
  expect(sent.raw).toEqual({ id: "rev-1", text: "Look again" });
});

test("flags read one way: a value or a switch, never a global's name, never the text flag's", () => {
  const { values, switches } = flagNames();
  expect([...values].filter((flag) => switches.has(flag))).toEqual([]);
  const globals = new Set([...GLOBAL_VALUE_FLAGS, ...GLOBAL_SWITCHES]);
  for (const op of OPERATIONS) {
    const keys = parameterSpecs(op).map((spec) => spec.key);
    expect({ op: op.name, clashes: keys.filter((key) => globals.has(key)) }).toEqual({
      op: op.name,
      clashes: [],
    });
    if (op.cli?.text !== undefined)
      expect({ op: op.name, from: keys.includes(TEXT_FLAG) }).toEqual({ op: op.name, from: false });
  }
});

test("a refused flag's message names the flags the command takes", async () => {
  const refused = async (...argv: readonly string[]): Promise<string> => {
    const err: string[] = [];
    const code = await run(argv, { out: () => {}, err: (line) => err.push(line) }, { cwd: "/", env: {} });
    expect(code).toBe(EXIT.usage);
    return err.join("\n");
  };
  const everywhere = "every command takes --change, --server, --json, --help";
  const awaitTakes = `subagent await takes --ids, --all, --any, --turn, --wait-seconds, --subagent; ${everywhere}`;
  // A flag no command has, and one only another command has.
  expect(await refused("subagent", "await", "rev-1", "--timeout", "600")).toBe(
    `unknown flag: --timeout — ${awaitTakes}`,
  );
  expect(await refused("subagent", "await", "rev-1", "--note", "x")).toBe(
    `subagent await does not take --note — ${awaitTakes}`,
  );
  // The text flag is one of a command's own; a command without any says so.
  expect(await refused("inbox", "ask", "--file", "q.json")).toBe(
    `unknown flag: --file — inbox ask takes --from; ${everywhere}`,
  );
  expect(await refused("workflow", "show", "--timeout", "1")).toBe(
    `unknown flag: --timeout — workflow show takes no flags of its own; ${everywhere}`,
  );
  // Words that name no command have no flags to list.
  expect(await refused("subagent", "--timeout", "1")).toBe("unknown flag: --timeout");
});

test("the inbox help states the header's limit", () => {
  expect(GROUP_HELP.inbox).toContain(`at most ${QUESTION_HEADER_LENGTH} characters`);
});
