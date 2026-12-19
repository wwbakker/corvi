import { expect, test } from "bun:test";
import type { WorkflowTemplateSummaryDto } from "@corvi/contracts/change-workflow";
import { templatePlaceOf } from "../src/workflow/templatePlace.ts";

/** Which file a block's reference opens, among the templates its change can use. */

const template = (key: string, id: string): WorkflowTemplateSummaryDto => ({
  key,
  id,
  label: id,
  source: key.startsWith("repository:")
    ? "repository"
    : key.startsWith("workspace:")
      ? "workspace"
      : "builtin",
});

const templates = [
  template("builtin:feature", "feature"),
  template("workspace:team/deploy", "team/deploy"),
  template("repository:orders-api:release", "release"),
  template("repository:orders-api:check", "check"),
  template("repository:web:check", "check"),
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

test("a reference that names no template, or several, says so", () => {
  expect(templatePlaceOf(templates, "gone")).toEqual({
    problem: 'no workflow template "gone" this change can use: it is gone, turned off or hidden by another',
  });
  expect(templatePlaceOf(templates, "check")).toEqual({
    problem:
      '"check" names several workflow template files — use one of repository:orders-api:check, repository:web:check',
  });
});
