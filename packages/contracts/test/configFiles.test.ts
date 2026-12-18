/** A configuration file's type is its double extension, and its identity the path without it. */
import { expect, test } from "bun:test";

import {
  checkoutAreaOf,
  configPathProblem,
  holdsCheckoutConfiguration,
  identityOf,
  isCheckoutConfigPath,
  nameOfIdentity,
  pathForIdentity,
  typeOf,
} from "../src/configFiles.ts";

test("a file's type is its double extension, at any depth; any other file has none", () => {
  expect(typeOf("setup.script.md")).toBe("script");
  expect(typeOf("brief.prompt.md")).toBe("prompt");
  expect(typeOf("agents/review/reviewer.subagent.md")).toBe("subagent");
  expect(typeOf("pi-bare.harness.md")).toBe("harness");
  expect(typeOf("a/b/agent-review.step.md")).toBe("step");
  expect(typeOf("feature.workflow.yaml")).toBe("workflow");
  expect(typeOf("principles/simplicity.principle.md")).toBe("principle");
  expect(typeOf("principles/decisions/effect-for-io.decision.md")).toBe("decision");
  expect(typeOf("notes.md")).toBeUndefined();
  expect(typeOf("feature.yaml")).toBeUndefined();
  // A bare extension has no name before it: it is no typed file.
  expect(typeOf(".step.md")).toBeUndefined();
  expect(typeOf("folder/.workflow.yaml")).toBeUndefined();
  // The type is the file's, not a folder's.
  expect(typeOf("x.step.md/notes.md")).toBeUndefined();
});

test("a typed file's identity is its path without the extension, and back", () => {
  expect(identityOf("agents/review/reviewer.subagent.md")).toBe("agents/review/reviewer");
  expect(identityOf("feature.workflow.yaml")).toBe("feature");
  expect(identityOf("notes.md")).toBeUndefined();
  expect(nameOfIdentity("agents/review/reviewer")).toBe("reviewer");
  expect(nameOfIdentity("reviewer")).toBe("reviewer");
  expect(pathForIdentity("agents/review/reviewer", "subagent")).toBe("agents/review/reviewer.subagent.md");
  expect(pathForIdentity("feature", "workflow")).toBe("feature.workflow.yaml");
});

test("a path with a colon cannot be named, so it is refused", () => {
  expect(configPathProblem("review/strict.step.md")).toBeUndefined();
  expect(configPathProblem("a:b.step.md")).toContain(":");
  expect(configPathProblem("team:x/plan.step.md")).toContain(":");
});

test("a checkout's configuration areas: .corvi/ is the configuration's own, docs/ only its principles and decisions", () => {
  expect(checkoutAreaOf(".corvi")?.prefix).toBe(".corvi/");
  expect(checkoutAreaOf("docs/principles/x.decision.md")?.prefix).toBe("docs/");
  expect(checkoutAreaOf("src/docs/x.decision.md")).toBeUndefined();

  expect(isCheckoutConfigPath(".corvi/review.step.md")).toBe(true);
  expect(isCheckoutConfigPath(".corvi/skills/x/SKILL.md")).toBe(true);
  expect(isCheckoutConfigPath(".corvi/SKILL.md")).toBe(false);
  expect(isCheckoutConfigPath(".corvi/stray.decision.md")).toBe(false);
  expect(isCheckoutConfigPath("docs/principles/simplicity.principle.md")).toBe(true);
  expect(isCheckoutConfigPath("docs/run.script.md")).toBe(false);
  expect(isCheckoutConfigPath("docs/x/SKILL.md")).toBe(false);

  // Where a `:` is refused: anywhere in .corvi/, only principles and decisions in docs/.
  expect(holdsCheckoutConfiguration(".corvi/a folder")).toBe(true);
  expect(holdsCheckoutConfiguration("docs/guides/style.md")).toBe(false);
  expect(holdsCheckoutConfiguration("docs/principles/a.decision.md")).toBe(true);
  expect(holdsCheckoutConfiguration("src/main.ts")).toBe(false);
});
