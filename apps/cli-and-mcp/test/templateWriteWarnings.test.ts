import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";

import { CLI_SURFACE } from "../src/command.ts";
import { workflowTemplatesWrite } from "../src/operations/workflow.ts";
import type { OperationContext } from "../src/operations/types.ts";

/**
 * Writing a workflow template answers with its label and what it is worth a look for, in every
 * scope: the server's listing after the write carries both.
 */
const WARNING = '"ship" is an agent step with no instructions';

const file = { id: "hollow", path: "/x/hollow.yaml", text: "label: Hollow\n", label: "Hollow" };

/** A context whose server answers a write with the listing it would now give. */
const answering = (body: unknown): OperationContext => ({
  client: makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async () =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }),
  }),
  role: { role: "change", changeId: "c-1" },
  env: {},
  cwd: "/",
  surface: CLI_SURFACE,
});

test("a template written to a checkout says its label and warnings, as one written to a scope does", async () => {
  const repository = await workflowTemplatesWrite.run(
    answering({
      repositories: [
        { repository: "other", files: [{ ...file, scope: "repository", repository: "other" }] },
        {
          repository: "orders-api",
          files: [{ ...file, scope: "repository", repository: "orders-api", warnings: [WARNING] }],
        },
      ],
    }),
    { id: "hollow", scope: "repository", repository: "orders-api", content: "label: Hollow\n" },
  );
  expect(repository.human).toBe(`wrote repository:orders-api:hollow\nwarnings:\n  ${WARNING}`);
  expect(repository.value).toEqual({
    scope: "repository",
    repository: "orders-api",
    id: "hollow",
    label: "Hollow",
    warnings: [WARNING],
  });

  const global = await workflowTemplatesWrite.run(
    answering({ workspaces: [], files: [{ ...file, scope: "global", warnings: [WARNING] }] }),
    { id: "hollow", scope: "global", content: "label: Hollow\n" },
  );
  expect(global.human).toBe(`wrote global:hollow\nwarnings:\n  ${WARNING}`);
  expect(global.value).toEqual({ scope: "global", id: "hollow", label: "Hollow", warnings: [WARNING] });

  // Nothing to look at: the answer is the one line it always was.
  const clean = await workflowTemplatesWrite.run(
    answering({ repositories: [{ repository: "orders-api", files: [{ ...file, scope: "repository" }] }] }),
    { id: "hollow", scope: "repository", repository: "orders-api", content: "label: Hollow\n" },
  );
  expect(clean.human).toBe("wrote repository:orders-api:hollow");
  expect(clean.value).toEqual({
    scope: "repository",
    repository: "orders-api",
    id: "hollow",
    label: "Hollow",
  });
});
