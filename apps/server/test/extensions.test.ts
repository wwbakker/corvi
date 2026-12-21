import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { changeDir, createChange, readChange, writeChange } from "../src/change/server/index.ts";
import { checkoutsOf, runEffect, withRuntimeConfig, testTempDir, rememberEnv } from "./helpers.ts";
import { Effect } from "effect";
import {
  changeTabsFor,
  extensionsFor,
  loaded,
  pagesFor,
  widgetsFor,
  wizardStepsFor,
} from "../src/integrations/index.ts";
import { dispatchIntegrationRoute } from "../src/integrations/dispatch.ts";
import { compileRoutes } from "../src/integrations/loaded.ts";
import { planIssueClose, repoFromRemote } from "@corvi/github/issues";
import { planIssueCompletion } from "@corvi/jira";
import { refOf, refLabel } from "@corvi/contracts/integrations/github-issues";
import { ticketOf } from "@corvi/jira/jira";
import { unknownIntegrationNames } from "../src/integrations/included.ts";
import { runtimeConfig, reloadConfigSync, type Workspace } from "../src/workspace/server/index.ts";
import type { Change } from "@corvi/changes/record";
/**
 * A changes root of its own, because creating a change writes one.
 */
let tmp: string;
const restoreConfig = rememberEnv("CORVI_CONFIG");
beforeAll(async () => {
  tmp = await testTempDir("extensions");
  process.env.CORVI_ROOT = tmp;
  process.env.CORVI_ARCHIVE_ROOT = join(tmp, "archive");
  // A config of its own: the changes root is not the only environment that leaks in. A
  // developer's own config — a workspace that names its extensions, say — would decide what
  // `extensionsFor` and the enablement rule see, and this file is about the included ones.
  process.env.CORVI_CONFIG = join(tmp, "runtimeConfig().json");
  reloadConfigSync();
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
  restoreConfig();
  reloadConfigSync();
});
const ws = (patch: Partial<Workspace> = {}): Workspace => ({ id: "test", name: "Test", ...patch });
/** What a request to an integration with these routes is answered: the status, the route that
 * answered with its parameters, and the `allow` of a 405. */
const answerOf = async (
  routes: readonly (readonly ["GET" | "POST", string])[],
  method: string,
  path: string,
): Promise<unknown> => {
  const response = await dispatchIntegrationRoute(
    new Request(`http://localhost/api/ext/sample/${path}`, { method }),
    [
      {
        name: "sample",
        routes: compileRoutes(
          routes.map(([on, pattern]) => ({
            method: on,
            path: pattern,
            handler: (_req, params) => Effect.succeed(Response.json({ pattern, params })),
          })),
        ),
      },
    ],
  );
  if (response === undefined) return undefined;
  return response.status === 200
    ? await response.json()
    : { status: response.status, allow: response.headers.get("allow") };
};
test("integration routes match :param patterns, the most specific first, as the core's do", async () => {
  const routes = [
    ["GET", "/services/:service"],
    ["GET", "/services/all"],
    ["GET", "/services/:service/versions"],
    ["GET", "/services/:service/deploy"],
    ["POST", "/services/:service/deploy"],
  ] as const;
  expect(await answerOf(routes, "GET", "services/web/versions")).toEqual({
    pattern: "/services/:service/versions",
    params: { service: "web" },
  });
  expect(await answerOf(routes, "GET", "services/web")).toEqual({
    pattern: "/services/:service",
    params: { service: "web" },
  });
  expect(await answerOf(routes, "GET", "services/all")).toEqual({ pattern: "/services/all", params: {} });
  expect(await answerOf(routes, "POST", "services/web/deploy")).toEqual({
    pattern: "/services/:service/deploy",
    params: { service: "web" },
  });
  // A path without the method says which it has.
  expect(await answerOf(routes, "POST", "services/web/versions")).toEqual({ status: 405, allow: "GET" });
  expect(await answerOf(routes, "PUT", "services/web/deploy")).toEqual({ status: 405, allow: "GET, POST" });
  // No pattern of that shape: undefined, which the server turns into its 404.
  expect(await answerOf(routes, "GET", "other")).toBeUndefined();
  expect(await answerOf(routes, "GET", "services/web/versions/extra")).toBeUndefined();
});
test("integration route params are percent-decoded", async () => {
  const service = async (part: string): Promise<unknown> =>
    answerOf([["GET", "/services/:service/versions"]], "GET", `services/${part}/versions`);
  const answer = (value: string): unknown => ({
    pattern: "/services/:service/versions",
    params: { service: value },
  });
  // The client encodes (encodeURIComponent), and a captured segment arrives decoded.
  expect(await service("a%20b")).toEqual(answer("a b"));
  expect(await service("web%2Fapi")).toEqual(answer("web/api"));
  // A malformed escape falls back to the raw segment rather than throwing.
  expect(await service("a%zz")).toEqual(answer("a%zz"));
});
test("a remote URL is read in every shape GitHub answers to", () => {
  const parse = (url: string): { owner: string; name: string } | undefined => repoFromRemote(url);
  expect(parse("https://github.com/owner/name.git")).toEqual({ owner: "owner", name: "name" });
  expect(parse("https://github.com/owner/name")).toEqual({ owner: "owner", name: "name" });
  expect(parse("git@github.com:owner/name.git")).toEqual({ owner: "owner", name: "name" });
  expect(parse("ssh://git@github.com/owner/name.git")).toEqual({ owner: "owner", name: "name" });
  expect(parse("git://github.com/owner/name.git")).toEqual({ owner: "owner", name: "name" });
  // A trailing newline is what some shells hand back.
  expect(parse("https://github.com/owner/name.git\n")).toEqual({ owner: "owner", name: "name" });
  // Not GitHub, not ours to guess at.
  expect(parse("https://gitlab.com/owner/name.git")).toBeUndefined();
  expect(parse("/some/local/path")).toBeUndefined();
});
test("a change's ticket is read from the extension's bag", () => {
  const bag: Change = {
    id: "A",
    branch: "A",
    checkouts: checkoutsOf([]),
    extensions: { jira: { key: "PROJ-2" } },
    createdAt: "",
  };
  const neither: Change = { id: "C", branch: "C", checkouts: checkoutsOf([]), createdAt: "" };
  expect(ticketOf(bag)).toBe("PROJ-2");
  expect(ticketOf(neither)).toBeUndefined();
});
test("a change.json key the core no longer names survives a rewrite", async () => {
  const id = "PROJ-UNKNOWN-FILE";
  const dir = changeDir({ id: id });
  await mkdir(dir, { recursive: true });
  await Bun.write(
    join(dir, "change.json"),
    `${JSON.stringify(
      { id, branch: id, checkouts: checkoutsOf([]), jira: "PROJ-1", createdAt: "2026-01-01T00:00:00.000Z" },
      null,
      2,
    )}\n`,
  );
  // The decoder preserves the key the core no longer types...
  const read = await runEffect(readChange(id));
  expect((read as { jira?: unknown } | null)?.jira).toBe("PROJ-1");
  // ...and a rewrite serializes what the preserve decode kept: the field is not lost.
  await runEffect(writeChange(read!));
  const again = JSON.parse(await Bun.file(join(dir, "change.json")).text()) as Record<string, unknown>;
  expect(again.jira).toBe("PROJ-1");
});
test("a nested change.json key the core no longer names survives a rewrite", async () => {
  const id = "PROJ-UNKNOWN-NESTED";
  const dir = changeDir({ id: id });
  await mkdir(dir, { recursive: true });
  await Bun.write(
    join(dir, "change.json"),
    `${JSON.stringify(
      {
        id,
        branch: id,
        checkouts: [{ path: "/tmp/x", location: "new", branch: { kind: "change" }, legacy: true }],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      null,
      2,
    )}\n`,
  );
  // The decoder keeps an unknown key inside a nested struct (a newer version's checkout field),
  // not just at the record's top level.
  const read = await runEffect(readChange(id));
  const checkouts = (read as { checkouts?: Record<string, unknown>[] } | null)?.checkouts ?? [];
  expect(checkouts[0]?.legacy).toBe(true);
  await runEffect(writeChange(read!));
  const again = JSON.parse(await Bun.file(join(dir, "change.json")).text()) as {
    checkouts: Record<string, unknown>[];
  };
  expect(again.checkouts[0]?.legacy).toBe(true);
});
test("a change.json carrying prototype-named keys round-trips them as own keys", async () => {
  const id = "PROJ-PROTOTYPE";
  const dir = changeDir({ id: id });
  await mkdir(dir, { recursive: true });
  // Written as text (not an object literal) so `__proto__` is an own key, as JSON.parse gives it.
  await Bun.write(
    join(dir, "change.json"),
    `{"id":${JSON.stringify(id)},"branch":${JSON.stringify(id)},` +
      `"createdAt":"2026-01-01T00:00:00.000Z",` +
      `"constructor":{"a":1},"toString":"keep-me","__proto__":{"polluted":"yes"},"extra":1}`,
  );
  const at = (value: Record<string, unknown>, key: string): unknown => value[key];
  const read = (await runEffect(readChange(id))) as unknown as Record<string, unknown>;
  expect(Object.hasOwn(read, "constructor")).toBe(true);
  expect(at(read, "constructor")).toEqual({ a: 1 });
  expect(Object.hasOwn(read, "toString")).toBe(true);
  expect(at(read, "toString")).toBe("keep-me");
  expect(Object.hasOwn(read, "__proto__")).toBe(true);
  expect(at(read, "__proto__")).toEqual({ polluted: "yes" });
  expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
  await runEffect(writeChange(read as unknown as Change));
  const written = JSON.parse(await Bun.file(join(dir, "change.json")).text()) as Record<string, unknown>;
  expect(Object.hasOwn(written, "constructor")).toBe(true);
  expect(at(written, "constructor")).toEqual({ a: 1 });
  expect(Object.hasOwn(written, "toString")).toBe(true);
  expect(at(written, "toString")).toBe("keep-me");
  expect(Object.hasOwn(written, "__proto__")).toBe(true);
  expect(at(written, "__proto__")).toEqual({ polluted: "yes" });
  expect(Object.getPrototypeOf(written)).toBe(Object.prototype);
});
test("an extension's issue is named by repository and number, and read from the bag", () => {
  const change: Change = {
    id: "A",
    branch: "A",
    checkouts: checkoutsOf([]),
    createdAt: "",
    extensions: { "github-issues": { repo: "/repos/thing", number: 7 } },
  };
  const ref = refOf(change);
  expect(ref).toEqual({ repo: "/repos/thing", number: 7 });
  expect(refLabel("owner/thing", ref!)).toBe("owner/thing#7");
  expect(refOf({ id: "B", branch: "B", checkouts: checkoutsOf([]), createdAt: "" })).toBeUndefined();
});
test("a workspace's enablement list may only name included integrations", () => {
  expect(unknownIntegrationNames(["jira", "github-issues"])).toEqual([]);
  expect(unknownIntegrationNames(["jira", "memory"])).toEqual(["memory"]);
  // An absent list means all of them, so it names nothing unknown.
  expect(unknownIntegrationNames(undefined)).toEqual([]);
});
test("a workspace that names no extensions has them all", () => {
  const enabled = extensionsFor(ws()).map((e) => e.name);
  // The built-ins, whatever they are — and the jira extension among them.
  expect(enabled).toEqual(loaded.map((e) => e.name));
  expect(enabled).toContain("jira");
});
test("a workspace that names its extensions gets exactly those, in registration order", () => {
  const enabled = extensionsFor(ws({ settings: { extensions: ["github", "github-issues"] } })).map(
    (e) => e.name,
  );
  expect(enabled).toEqual(["github", "github-issues"]);
  // An empty list means none: an extension cannot sneak back in.
  expect(extensionsFor(ws({ settings: { extensions: [] } }))).toEqual([]);
  // A name nothing loaded answers for is simply not there.
  expect(
    extensionsFor(ws({ settings: { extensions: ["github-issues", "nonexistent"] } })).map((e) => e.name),
  ).toEqual(["github-issues"]);
});
test("the wizard's steps follow the phases and the enablement", () => {
  const withJira = wizardStepsFor(ws({ settings: { extensions: ["jira", "github-issues"] } }));
  // Issue steps first (they prefill the change), repository-aware steps after the repositories.
  expect(withJira.map((s) => [s.extension, s.phase])).toEqual([
    ["jira", "issue"],
    ["github-issues", "repos"],
  ]);
  // A context that dropped jira has no step to show for it, not an empty one.
  const withoutJira = wizardStepsFor(ws({ settings: { extensions: ["github-issues"] } }));
  expect(withoutJira.map((s) => s.extension)).toEqual(["github-issues"]);
});
test("an extension's page is offered only in a context that has it", () => {
  const withBoth = pagesFor(ws({ settings: { extensions: ["azure-devops", "leftovers"] } }));
  expect(withBoth.map((p) => [p.extension, p.id])).toEqual([
    ["azure-devops", "azure-devops"],
    ["leftovers", "leftovers"],
  ]);
  // A context that dropped leftovers has no Leftovers entry, not an empty one.
  const withoutLeftovers = pagesFor(ws({ settings: { extensions: ["azure-devops"] } }));
  expect(withoutLeftovers.map((p) => p.extension)).not.toContain("leftovers");
});
test("a change tab is offered only in a context that has the integration", () => {
  expect(changeTabsFor(ws({ settings: { extensions: ["review"] } }))).toEqual([
    { id: "review", title: "Files", extension: "review", layout: "full" },
  ]);
  // A context that dropped review has no tab for it, not an empty one.
  expect(changeTabsFor(ws({ settings: { extensions: ["notes"] } }))).toEqual([]);
});
test("dashboard widgets follow the enablement", async () => {
  await withRuntimeConfig(
    {
      workspaces: [
        { id: "with-notes", name: "Notes", settings: { extensions: ["notes"] } },
        { id: "no-widgets", name: "None", settings: { extensions: [] } },
      ],
    },
    () => {
      const change: Change = { id: "W", branch: "W", checkouts: checkoutsOf([]), createdAt: "" };
      expect(widgetsFor({ ...change, workspace: "with-notes" })).toEqual([
        { id: "notes", title: "Notes", extension: "notes", column: "left" },
      ]);
      // A context without notes has no widget to show, not an empty one.
      expect(widgetsFor({ ...change, workspace: "no-widgets" })).toEqual([]);
    },
  );
});
test("a completion step is planned only when the change has something for it", () => {
  // The jira planner: planned for a change with a ticket in its bag, absent without one.
  const withBag: Change = {
    id: "B",
    branch: "B",
    checkouts: checkoutsOf([]),
    createdAt: "",
    extensions: { jira: { key: "PROJ-2" } },
  };
  expect(planIssueCompletion(withBag, runtimeConfig())?.label).toBe("move PROJ-2 to Done");
  expect(
    planIssueCompletion({ id: "C", branch: "C", checkouts: checkoutsOf([]), createdAt: "" }, runtimeConfig()),
  ).toBeUndefined();
  // The github-issues planner: the label names the issue without a subprocess, so the plan is
  // honest about what is coming before anything runs.
  const ghPlanned = planIssueClose({
    id: "D",
    branch: "D",
    checkouts: checkoutsOf([]),
    createdAt: "",
    extensions: { "github-issues": { repo: "/r/thing", number: 9 } },
  });
  expect(ghPlanned?.label).toBe("close thing#9");
  expect(planIssueClose({ id: "E", branch: "E", checkouts: checkoutsOf([]), createdAt: "" })).toBeUndefined();
});
test("the wizard's payload lands on the change record, verbatim and per extension", async () => {
  const created = await runEffect(
    createChange({
      id: "PROJ-BAG",
      checkouts: checkoutsOf(["/tmp/whatever-repo"]),
      workspace: "test",
      extensions: {
        jira: { key: "PROJ-5" },
        "github-issues": { repo: "/repos/thing", number: 12 },
      },
    }),
  );
  const read = await Effect.runPromise(readChange("PROJ-BAG"));
  // The core stores what the extensions picked and never looks inside: both survive as written.
  expect(read?.extensions).toEqual({
    jira: { key: "PROJ-5" },
    "github-issues": { repo: "/repos/thing", number: 12 },
  });
  expect(ticketOf(created)).toBe("PROJ-5");
});
