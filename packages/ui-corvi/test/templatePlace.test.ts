import { expect, test } from "bun:test";
import { templatePlaceOf } from "../src/workflow/templatePlace.ts";

/** Which file a block's reference opens, among the templates its change can use. */

const templates = [
  "builtin:feature",
  "builtin:deploy",
  "workspace:team/deploy",
  "repository:orders-api:release",
  "repository:orders-api:check",
  "repository:web:check",
];

test("a reference opens the file it names, in the source that has it", () => {
  expect(templatePlaceOf(templates, "feature")).toEqual({ source: "builtin", path: "feature.workflow.yaml" });
  const deploy = { source: "workspace", path: "team/deploy.workflow.yaml" } as const;
  for (const reference of ["deploy", "team/deploy", "workspace:team/deploy"])
    expect(templatePlaceOf(templates, reference)).toEqual(deploy);
  expect(templatePlaceOf(templates, "release")).toEqual({
    source: "repository",
    repository: "orders-api",
    path: ".corvi/release.workflow.yaml",
  });
  expect(templatePlaceOf(templates, "repository:web:check")).toMatchObject({ repository: "web" });
});

test("a template hidden by a more specific one opens by its key; the bare name means the other", () => {
  expect(templatePlaceOf(templates, "builtin:deploy")).toEqual({
    source: "builtin",
    path: "deploy.workflow.yaml",
  });
  expect(templatePlaceOf(templates, "deploy")).toMatchObject({ source: "workspace" });
});

test("a reference that names no template, or several, says so", () => {
  expect(templatePlaceOf(templates, "gone")).toEqual({
    problem: 'no workflow template "gone" to open: it is gone, or its file does not read',
  });
  expect(templatePlaceOf(templates, "check")).toEqual({
    problem:
      '"check" names several workflow template files — use one of repository:orders-api:check, repository:web:check',
  });
});
