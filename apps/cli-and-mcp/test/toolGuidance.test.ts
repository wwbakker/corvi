/** The tools' guidance against what a pane is offered: it never sends an agent to a tool or an
 * operation its pane does not have. */
import { expect, test } from "bun:test";

import type { Role } from "../src/change-context.ts";
import { serverInstructions, toolDefinitions, type PaneSetup } from "../src/mcp/tools.ts";

const CHANGE: Role = { role: "change", changeId: "c-1" };
const PROJECT: Role = { role: "project", workspace: "personal", project: "notes" };

/** Every "the X tool's Y" in a pane's tool descriptions, as `X Y`. */
const mentions = (role: Role, setup: PaneSetup = {}): readonly string[] =>
  toolDefinitions(role, setup).flatMap((tool) =>
    [...tool.description.matchAll(/the (\w+) tool's ([\w.-]*\w)/g)].map(([, name, key]) => `${name} ${key}`),
  );

const offered = (role: Role, setup: PaneSetup = {}): readonly string[] =>
  toolDefinitions(role, setup).flatMap((tool) =>
    [...tool.operations.keys()].map((key) => `${tool.name} ${key}`),
  );

test("an operation the guidance names in another tool is one the pane is offered", () => {
  const panes: readonly (readonly [Role, PaneSetup])[] = [
    [{ role: "none" }, {}],
    [PROJECT, {}],
    ...([undefined, "corvi", "harness", "none"] as const).flatMap((subagents) =>
      [true, false].map(
        (questionsThroughCorvi) =>
          [CHANGE, { questionsThroughCorvi, ...(subagents === undefined ? {} : { subagents }) }] as const,
      ),
    ),
  ];
  for (const [role, setup] of panes) {
    const operations = offered(role, setup);
    const missing = mentions(role, setup).filter((mention) => !operations.includes(mention));
    expect({ role, setup, missing }).toEqual({ role, setup, missing: [] });
  }
});

test("the guidance names the other tools' operations where the pane has them", () => {
  expect(mentions(PROJECT)).toEqual(expect.arrayContaining(["feedback merge", "feedback comment"]));
  expect(mentions(CHANGE)).toContain("subagent screen");
  expect(mentions(CHANGE, { subagents: "harness" })).not.toContain("subagent screen");
});

test("a project's pane gets the project, its queue, its workspace's feedback, and changes to look at and make", () => {
  expect(toolDefinitions(PROJECT).map((tool) => tool.name)).toEqual([
    "project",
    "orchestrator",
    "feedback",
    "change",
  ]);
  // Any agent of the project can pick up feedback, when asked.
  expect(offered(PROJECT)).toEqual(expect.arrayContaining(["orchestrator start", "orchestrator await"]));
  expect(offered(PROJECT)).toContain("project schedule.list");
  const operations = offered(PROJECT).filter((name) => name.startsWith("change "));
  expect(operations.toSorted()).toEqual(["change create", "change list", "change show"]);
  expect(serverInstructions(PROJECT)).toContain("the Corvi project notes of the workspace personal");
  expect(serverInstructions(PROJECT)).toContain("PROJECT.md");
});

test("a change's agent is told where its project's files are, only when it has a project", () => {
  expect(serverInstructions(CHANGE, { projectDirectory: "/p/notes" })).toContain(
    "whose folder is /p/notes: read PROJECT.md there",
  );
  expect(serverInstructions(CHANGE)).not.toContain("PROJECT.md");
});
