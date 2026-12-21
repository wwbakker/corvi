/** The tools' guidance against what a pane is offered: it never sends an agent to a tool or an
 * operation its pane does not have. */
import { expect, test } from "bun:test";

import type { Role } from "../src/change-context.ts";
import { toolDefinitions, type PaneSetup } from "../src/mcp/tools.ts";

const CHANGE: Role = { role: "change", changeId: "c-1" };
const ORCHESTRATOR: Role = { role: "orchestrator", workspace: "personal" };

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
    [ORCHESTRATOR, {}],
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
  expect(mentions(ORCHESTRATOR)).toEqual(expect.arrayContaining(["feedback merge", "feedback comment"]));
  expect(mentions(CHANGE)).toContain("subagent screen");
  expect(mentions(CHANGE, { subagents: "harness" })).not.toContain("subagent screen");
});
