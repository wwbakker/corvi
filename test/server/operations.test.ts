/**
 * The operation table's own rules: names are unique, every CLI command is in it, the
 * integrations' protocol is never offered to a model, and each operation's rules are worded with
 * the caller's own parameter names.
 */
import { expect, test } from "bun:test";

import { CLI_SURFACE } from "../../apps/cli-and-mcp/src/command.ts";
import { EXIT } from "../../apps/cli-and-mcp/src/errors.ts";
import { MCP_SURFACE } from "../../apps/cli-and-mcp/src/mcp/tools.ts";
import { COMMANDS } from "../../apps/cli-and-mcp/src/help.ts";
import { OPERATIONS, operationNamed, prepare } from "../../apps/cli-and-mcp/src/operations/index.ts";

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

test("the integrations' protocol is integration-only: status, subagent next and turn", () => {
  const integration = OPERATIONS.filter((op) => op.audience === "integration").map((op) => op.name);
  expect(integration.toSorted()).toEqual(["status", "subagent.next", "subagent.turn"]);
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
  expect(() => prepare(operationNamed("action.profile.write"), {}, MCP_SURFACE)).toThrow(
    "setup action.profile.write needs id:",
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
});
