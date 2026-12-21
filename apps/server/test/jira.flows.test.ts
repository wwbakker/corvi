import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Result } from "effect";
import { Cache, Settings } from "@corvi/contracts/capabilities";
import type { Capabilities } from "../src/integrations/api/capabilities.ts";
import { runtimeCache } from "../src/capabilities/runtime.ts";
import { CacheLive, capabilitiesLayer } from "../src/integrations/services.ts";
import {
  createChange,
  completeChange,
  readChange,
  reopenChange,
  writeChange,
} from "../src/change/server/index.ts";
import { runtimeConfig, workspaceById, type Workspace } from "../src/workspace/server/index.ts";
import type { Change } from "@corvi/changes/record";
import jiraExtension from "@corvi/jira";
import {
  boardIssues,
  chooseFilteredBoard,
  chooseLocatedBoard,
  createIssue,
  globalOf,
  issueByKey,
  issueFrom,
  issuesByKeys,
  listSprints,
  moveIssue,
  moveIssueToActiveSprint,
  siteFor,
  siteOf,
  siteOfWorkspace,
  ticketOf,
} from "@corvi/jira/jira";
import { assignIssue, moveIssueOnComplete, moveIssueOnStart } from "@corvi/jira";
import { assignTicketOnCreate, startTicket } from "../src/change/tickets.ts";
import { jiraFetch } from "@corvi/jira/jiraHttp";
import { accountId } from "@corvi/jira/account";
import {
  captureErrors,
  callGuarded,
  checkoutsOf,
  runCancel,
  runEffect,
  testTempDir,
  failureOf,
} from "./helpers.ts";

/**
 * The Jira extension's server half, driven through a stubbed `fetch`. Every test states its site
 * as the settings Corvi actually reads — a `Site` value, or a workspace carrying one — and stubs
 * only the HTTP boundary, so URL building, auth, error mapping and the request bodies are
 * exercised as the server produces them.
 */

// --- The fetch stub ---------------------------------------------------------------------------

type FetchCall = { url: URL; init: RequestInit | undefined };
type FetchHandler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

const originalFetch: typeof fetch = globalThis.fetch;
const fetchCalls: FetchCall[] = [];

/** Replace `fetch` for one test. The handler's synchronous throw becomes a rejected call, which
 * is how a real network failure reaches `jiraFetch`. */
const stubFetch = (handler: FetchHandler): void => {
  fetchCalls.length = 0;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof URL ? input : new URL(String(input));
    fetchCalls.push({ url, init });
    return Promise.resolve().then(() => handler(url, init));
  }) as typeof fetch;
};

const json = (body: unknown, status = 200, statusText?: string): Response =>
  new Response(JSON.stringify(body), { status, statusText });

const text = (body: string, status = 200, statusText?: string): Response =>
  new Response(body, { status, statusText });

const noContent = (): Response => new Response(null, { status: 204 });

const runEither = <A, E>(effect: Effect.Effect<A, E, Settings | Cache>): Promise<Result.Result<A, E>> =>
  Effect.runPromise(
    Effect.result(Effect.provide(Effect.provideService(effect, Settings, runtimeConfig()), CacheLive)),
  );

/** What was sent as authorization, which is the whole of what basic auth is. */
const authHeader = (call: FetchCall): string =>
  (call.init?.headers as Record<string, string>)["authorization"] ?? "";

// --- The site every test speaks to ------------------------------------------------------------

/** A working site: the server, the account, the project, and the board explicitly so no test
 * depends on the project→board lookup it is not about. */
const SITE = {
  server: "https://example.atlassian.net",
  email: "someone@example.com",
  project: "PROJ",
  board: "169",
};

/** The same site in a workspace's own bag, so a test that clears the config root's default still
 * has one, and `settings` overrides one field without restating the rest. */
const jiraWorkspace = (id: string, fields: Record<string, string> = {}): Workspace => ({
  id,
  name: id,
  settings: { extensionSettings: { jira: { ...SITE, ...fields } } },
});

/** A workspace with nothing configured at all — the state every workspace is in until the
 * settings page is visited once. */
const bareWorkspace = (id: string): Workspace => ({
  id,
  name: id,
  settings: { extensionSettings: { jira: {} } },
});

const change = (over: Partial<Change> = {}): Change => ({
  id: "PROJ-1",
  branch: "PROJ-1-thing",
  checkouts: checkoutsOf([]),
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

// --- Environment and config isolation ---------------------------------------------------------

const ENV_KEYS = [
  "JIRA_API_TOKEN",
  "OTHER_JIRA_TOKEN",
  "CORVI_JIRA_SPRINT_STATES",
  "CORVI_JIRA_ISSUE_TYPES",
  "CORVI_JIRA_ISSUE_TYPE",
  "CORVI_JIRA_ASSIGNEE",
] as const;

const originalEnv = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));
const setEnv = (key: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

// The config object is shared by reference across the server; the tests mutate and restore it.
const originalWorkspaces = runtimeConfig().workspaces;
const originalExtensionSettings = runtimeConfig().extensionSettings;

beforeEach(() => {
  runtimeCache().clear();
  // Every test starts from a clean default site: what the machine's own config file happens to
  // hold is not what these tests are about, and a default leaking in would make one pass for the
  // wrong reason.
  runtimeConfig().extensionSettings = undefined;
});

afterEach(() => {
  runtimeConfig().workspaces = originalWorkspaces;
  runtimeConfig().extensionSettings = originalExtensionSettings;
  globalThis.fetch = originalFetch;
  for (const [key, value] of originalEnv) setEnv(key, value);
  fetchCalls.length = 0;
  runtimeCache().clear();
});

// The link route writes the change record, so its tests own a change root of their own — a
// store write must never reach whatever root the rest of the run points at.
let linkRoot: string;

beforeAll(async () => {
  linkRoot = await testTempDir("jira-link");
  process.env.CORVI_ROOT = join(linkRoot, "changes");
});

afterAll(async () => {
  await rm(linkRoot, { recursive: true, force: true });
});

// --- jiraFetch: URL, auth and error mapping ---------------------------------------------------

test("jiraFetch asks the site with basic auth and only the defined query parameters", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => json({ ok: true }));

  const result = await runEffect(
    jiraFetch<{ ok: boolean }>("/rest/api/3/issue/PROJ-1", {
      site: SITE,
      query: { fields: "summary", nextPageToken: undefined },
    }),
  );

  expect(result).toEqual({ ok: true });
  const call = fetchCalls[0]!;
  expect(call.url.origin + call.url.pathname).toBe("https://example.atlassian.net/rest/api/3/issue/PROJ-1");
  expect(call.url.searchParams.get("fields")).toBe("summary");
  // An undefined query value is not sent at all, rather than sent as the string "undefined".
  expect(call.url.searchParams.has("nextPageToken")).toBe(false);
  const headers = call.init?.headers as Record<string, string>;
  expect(call.init?.method).toBe("GET");
  expect(headers["authorization"]).toBe(`Basic ${btoa("someone@example.com:secret")}`);
  expect(headers["content-type"]).toBeUndefined();
});

test("jiraFetch sends a body as JSON with the content-type that implies", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => json({ key: "PROJ-1" }));

  await runEffect(
    jiraFetch("/rest/api/3/issue", {
      site: SITE,
      method: "POST",
      body: { fields: { summary: "Do it" } },
    }),
  );

  const call = fetchCalls[0]!;
  expect(call.init?.method).toBe("POST");
  expect((call.init?.headers as Record<string, string>)["content-type"]).toBe("application/json");
  expect(JSON.parse(call.init?.body as string)).toEqual({ fields: { summary: "Do it" } });
});

test("jiraFetch reads an empty response body as no value", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => noContent());
  expect(await runEffect(jiraFetch("/rest/api/3/issue/PROJ-1", { site: SITE }))).toBeUndefined();
});

test("jiraFetch maps Jira's errorMessages and errors onto one line", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => json({ errorMessages: ["Issue does not exist"], errors: { summary: "is required" } }, 400));

  const either = await runEither(jiraFetch("/rest/api/3/issue/PROJ-1", { site: SITE }));
  expect(Result.isFailure(either)).toBe(true);
  {
    const failure = failureOf(either);
    {
      expect(failure.message).toBe("jira 400: Issue does not exist; is required");
    }
  }
});

test("jiraFetch falls back to the first line, then the status text, for an unexplained error", async () => {
  setEnv("JIRA_API_TOKEN", "secret");

  stubFetch(() => text("server exploded\nmore noise", 502, "Bad Gateway"));
  const firstLine = await runEither(jiraFetch("/x", { site: SITE }));
  {
    const failure = failureOf(firstLine);
    expect(failure.message).toBe("jira 502: server exploded");
  }

  // An empty body has no first line, so the status text is the only thing left to say.
  stubFetch(() => text("", 500, "Internal Server Error"));
  const empty = await runEither(jiraFetch("/x", { site: SITE }));
  {
    const failure = failureOf(empty);
    expect(failure.message).toBe("jira 500: Internal Server Error");
  }
});

test("jiraFetch reports a failed request and a failed body read as BadRequestError", async () => {
  setEnv("JIRA_API_TOKEN", "secret");

  stubFetch(() => {
    throw new Error("connection refused");
  });
  const network = await runEither(jiraFetch("/x", { site: SITE }));
  {
    const failure = failureOf(network);
    {
      expect(failure.message).toBe("jira request failed: connection refused");
    }
  }

  stubFetch(
    () =>
      ({
        ok: true,
        status: 200,
        statusText: "OK",
        text: () => Promise.reject(new Error("body gone")),
      }) as Response,
  );
  const body = await runEither(jiraFetch("/x", { site: SITE }));
  {
    const failure = failureOf(body);
    expect(failure.message).toBe("jira response failed: body gone");
  }
});

test("jiraFetch reads a non-JSON success body as a BadRequestError", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => text("not json", 200));
  const either = await runEither(jiraFetch("/x", { site: SITE }));
  expect(Result.isFailure(either)).toBe(true);
  {
    const failure = failureOf(either);
    expect(failure.message.length).toBeGreaterThan(0);
  }
});

test("jiraFetch names the field that is not configured, and asks Jira nothing", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => json({ ok: true }));

  // Nothing at all.
  const noServer = await runEither(jiraFetch("/x"));
  expect(Result.isFailure(noServer)).toBe(true);
  {
    const failure = failureOf(noServer);
    {
      expect(failure.message).toBe("no Jira server for this workspace — set Server in Settings");
    }
  }

  // A server but no account.
  const noEmail = await runEither(jiraFetch("/x", { site: { server: SITE.server } }));
  {
    const failure = failureOf(noEmail);
    {
      expect(failure.message).toBe(
        "no Jira account email for this workspace — set Account email in Settings",
      );
    }
  }

  // A token, absolutely not: the failure is decided before the request.
  setEnv("JIRA_API_TOKEN", undefined);
  const noToken = await runEither(jiraFetch("/x", { site: { server: SITE.server, email: SITE.email } }));
  {
    const failure = failureOf(noToken);
    {
      expect(failure.message).toBe(
        "no Jira token for this workspace — set API token in Settings, or export JIRA_API_TOKEN",
      );
    }
  }
  expect(fetchCalls.length).toBe(0);
});

test("jiraFetch takes the token from the site's own environment variable", async () => {
  setEnv("JIRA_API_TOKEN", undefined);
  setEnv("OTHER_JIRA_TOKEN", "other-secret");
  stubFetch(() => json({ ok: true }));

  await runEffect(jiraFetch("/x", { site: { ...SITE, tokenEnv: "OTHER_JIRA_TOKEN" } }));
  expect(authHeader(fetchCalls[0]!)).toBe(`Basic ${btoa("someone@example.com:other-secret")}`);

  // The variable's name is the one the failure names, so a second site says its own.
  const either = await runEither(jiraFetch("/x", { site: { ...SITE, tokenEnv: "OTHER_JIRA_TOKEN" } }));
  expect(Result.isFailure(either)).toBe(false);

  setEnv("OTHER_JIRA_TOKEN", undefined);
  const missing = await runEither(
    jiraFetch("/x", { site: { server: SITE.server, email: SITE.email, tokenEnv: "OTHER_JIRA_TOKEN" } }),
  );
  {
    const failure = failureOf(missing);
    {
      expect(failure.message).toBe(
        "no Jira token for this workspace — set API token in Settings, or export OTHER_JIRA_TOKEN",
      );
    }
  }
});

test("a stored token is used, and beats the environment's", async () => {
  setEnv("JIRA_API_TOKEN", "env-secret");
  stubFetch(() => json({ ok: true }));

  await runEffect(jiraFetch("/x", { site: { ...SITE, token: "stored-secret" } }));
  expect(authHeader(fetchCalls[0]!)).toBe(`Basic ${btoa("someone@example.com:stored-secret")}`);

  // With nothing stored, the variable is the credential, which is the fallback it is.
  await runEffect(jiraFetch("/x", { site: SITE }));
  expect(authHeader(fetchCalls[1]!)).toBe(`Basic ${btoa("someone@example.com:env-secret")}`);

  // An empty string is not a stored token: empty means unset everywhere else, and here too.
  await runEffect(jiraFetch("/x", { site: { ...SITE, token: "  " } }));
  expect(authHeader(fetchCalls[2]!)).toBe(`Basic ${btoa("someone@example.com:env-secret")}`);
});

test("a bare host is asked as https, and an address that is not one is a sentence", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => json({ ok: true }));

  await runEffect(jiraFetch("/x", { site: { server: "example.atlassian.net/", email: SITE.email } }));
  expect(fetchCalls[0]!.url.origin).toBe("https://example.atlassian.net");
  // A path pasted along with the address is no part of where the API lives.
  await runEffect(
    jiraFetch("/x", { site: { server: "https://example.atlassian.net/jira/software", email: SITE.email } }),
  );
  expect(fetchCalls[1]!.url.pathname).toBe("/x");

  for (const server of ["not a host", "ftp://x.example", "https://"]) {
    const either = await runEither(jiraFetch("/x", { site: { server, email: SITE.email } }));
    {
      const failure = failureOf(either);
      {
        expect(failure.message).toBe(`"${server}" is not a server address — set Server in Settings`);
      }
    }
  }
  // Refused before the request, not by it.
  expect(fetchCalls.length).toBe(2);
});

// --- Site and global settings resolution ------------------------------------------------------

test("siteOfWorkspace overrides the default site field by field", () => {
  runtimeConfig().extensionSettings = {
    jira: { server: "https://default.example", email: "default@example.com", project: "DEF", board: "1" },
  };

  // Nothing of its own: everything comes from the default.
  expect(siteOfWorkspace(runtimeConfig(), {})).toEqual({
    server: "https://default.example",
    email: "default@example.com",
    project: "DEF",
    board: "1",
    tokenEnv: undefined,
    token: undefined,
  });

  // Its own bag wins where it speaks, and inherits where it is silent.
  expect(
    siteOfWorkspace(runtimeConfig(), {
      settings: { extensionSettings: { jira: { project: "PROJ", token: "own-token" } } },
    }),
  ).toEqual({
    server: "https://default.example",
    email: "default@example.com",
    project: "PROJ",
    board: "1",
    tokenEnv: undefined,
    token: "own-token",
  });
});

test("a workspace that names its own token variable does not inherit the default's token", () => {
  runtimeConfig().extensionSettings = {
    jira: { server: SITE.server, email: SITE.email, token: "default-token", tokenEnv: "DEFAULT_TOKEN" },
  };

  // Silent about the credential: the default site's token is the one that applies.
  expect(siteOfWorkspace(runtimeConfig(), {}).token).toBe("default-token");

  // It says where its credential comes from, so the default's stored token is not also its own —
  // otherwise one client's token would be sent to another with no way to say otherwise.
  expect(
    siteOfWorkspace(runtimeConfig(), {
      settings: { extensionSettings: { jira: { tokenEnv: "CLIENT_TOKEN" } } },
    }),
  ).toEqual({
    server: SITE.server,
    email: SITE.email,
    project: undefined,
    board: undefined,
    tokenEnv: "CLIENT_TOKEN",
    token: undefined,
  });
});

test("siteOf and siteFor resolve a change's and an id's Jira", () => {
  runtimeConfig().workspaces = [
    { id: "client", name: "Client", settings: { extensionSettings: { jira: { project: "CLI" } } } },
    { id: "other", name: "Other" },
  ];
  expect(siteOf(runtimeConfig(), { workspace: "client" }).project).toBe("CLI");
  expect(siteFor(runtimeConfig(), "client").project).toBe("CLI");
  expect(siteFor(runtimeConfig(), "other")).toEqual({
    server: undefined,
    email: undefined,
    project: undefined,
    board: undefined,
    tokenEnv: undefined,
    token: undefined,
  });
  // An unknown id falls back to the first workspace, where a change without one lives.
  expect(siteFor(runtimeConfig(), "nope").project).toBe("CLI");
});

test("globalOf resolves the one chain: env, then the workspace's bag, then the global bag, then the shipped default", () => {
  // Nothing set anywhere: the shipped defaults answer.
  expect(globalOf({})).toEqual({
    assignee: "",
    startTransition: "In Progress",
    doneTransition: "Done",
  });

  // An empty string and a non-string bag value both mean "not set" and fall back to the default.
  const bagged = {
    extensionSettings: {
      jira: { assignee: "bag@example.com", startTransition: "  ", doneTransition: ["Done", "Closed"] },
    },
  };
  expect(globalOf(bagged)).toEqual({
    assignee: "bag@example.com",
    startTransition: "In Progress",
    doneTransition: "Done",
  });

  // A value with text is used as written: the trim is only the emptiness test.
  const spaced = { extensionSettings: { jira: { assignee: "  bag  " } } };
  expect(globalOf(spaced).assignee).toBe("  bag  ");

  // The workspace's bag sits above the global one, and a workspace that says nothing inherits.
  const own = { settings: { extensionSettings: { jira: { assignee: "own@example.com" } } } };
  expect(globalOf(bagged, own).assignee).toBe("own@example.com");
  expect(globalOf(bagged, { settings: {} }).assignee).toBe("bag@example.com");

  // The environment variable beats every level below it — the page shows the field locked.
  setEnv("CORVI_JIRA_ASSIGNEE", "env@example.com");
  expect(globalOf({}).assignee).toBe("env@example.com");
  expect(globalOf(bagged, own).assignee).toBe("env@example.com");
});

test("issueFrom tolerates absent fields and trims the summary", () => {
  expect(issueFrom({ key: "K" })).toEqual({
    key: "K",
    summary: "",
    assignee: "",
    status: "",
    type: "",
    sprint: "",
  });
  expect(
    issueFrom({ key: "K", fields: { summary: "  hi  ", status: {}, assignee: {}, issuetype: {} } }),
  ).toEqual({ key: "K", summary: "hi", assignee: "", status: "", type: "", sprint: "" });
});

// --- Sprints and the board --------------------------------------------------------------------

test("listSprints names the board's sprints and honours the state override", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  setEnv("CORVI_JIRA_SPRINT_STATES", "active");
  stubFetch((url) =>
    url.pathname === "/rest/agile/1.0/board/169/sprint"
      ? json({ values: [{ id: 1, name: "Sprint 1", state: "active" }] })
      : text("unexpected", 500),
  );

  const sprints = await runEffect(listSprints(SITE));
  // Jira answers with a numeric id; ours is a string key.
  expect(sprints).toEqual([{ id: "1", name: "Sprint 1", state: "active" }]);
  expect(fetchCalls[0]!.url.searchParams.get("state")).toBe("active");
});

test("listSprints says what is missing rather than which id it could not find", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => text("never", 500));

  // A workspace with no server at all is told that, not that its board is missing.
  const noServer = await runEither(listSprints({}));
  {
    const failure = failureOf(noServer);
    {
      expect(failure.message).toBe("no Jira server for this workspace — set Server in Settings");
    }
  }

  // A server, but nothing to find a board from.
  const noBoard = await runEither(listSprints({ server: SITE.server, email: SITE.email }));
  {
    const failure = failureOf(noBoard);
    {
      expect(failure.message).toBe("no Jira board for this workspace — set Project or Board in Settings");
    }
  }
  expect(fetchCalls.length).toBe(0);
});

test("the board is found from the project when Board is not set", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch((url) =>
    url.pathname === "/rest/agile/1.0/board"
      ? json({ values: [{ id: 169, name: "PROJ board" }] })
      : url.pathname === "/rest/agile/1.0/board/169/sprint"
        ? json({ values: [] })
        : text("unexpected", 500),
  );

  expect(await runEffect(listSprints({ server: SITE.server, email: SITE.email, project: "PROJ" }))).toEqual(
    [],
  );
  expect(fetchCalls[0]!.url.pathname).toBe("/rest/agile/1.0/board");
  expect(fetchCalls[0]!.url.searchParams.get("projectLocation")).toBe("PROJ");
  expect(fetchCalls[1]!.url.pathname).toBe("/rest/agile/1.0/board/169/sprint");
});

/** A board list that answers each of the two questions its own way, as a real site does. */
const boardLists =
  (answers: { located: unknown[]; filtered: unknown[] }) =>
  (url: URL): Response => {
    if (url.pathname === "/rest/agile/1.0/board") {
      if (url.searchParams.has("projectLocation")) return json({ values: answers.located, isLast: true });
      if (url.searchParams.has("projectKeyOrId")) return json({ values: answers.filtered, isLast: true });
    }
    if (/^\/rest\/agile\/1\.0\/board\/\d+\/sprint$/.test(url.pathname)) return json({ values: [] });
    return text("unexpected", 500);
  };

const lookedUp = (): string[] =>
  fetchCalls
    .filter((c) => c.url.pathname === "/rest/agile/1.0/board")
    .map((c) => [...c.url.searchParams.keys()].filter((k) => k !== "startAt").join());

test("the board located in the project wins, and the filter is not asked", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(
    boardLists({
      located: [{ id: 4169, name: "PDH bord", location: { projectKey: "PDH" } }],
      filtered: [{ id: 288, name: "OSDB", location: { projectKey: "OSDB" } }],
    }),
  );

  await runEffect(listSprints({ server: SITE.server, email: SITE.email, project: "PDH" }));

  expect(lookedUp()).toEqual(["projectLocation"]);
  expect(fetchCalls.at(-1)!.url.pathname).toBe("/rest/agile/1.0/board/4169/sprint");
});

test("with no located board, the filter's personal board is picked", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(
    boardLists({ located: [], filtered: [{ id: 12, name: "CM personal", location: { name: "Someone" } }] }),
  );

  await runEffect(listSprints({ server: SITE.server, email: SITE.email, project: "CM" }));

  expect(lookedUp()).toEqual(["projectLocation", "projectKeyOrId"]);
  expect(fetchCalls.at(-1)!.url.pathname).toBe("/rest/agile/1.0/board/12/sprint");
});

test("a filter board located in another project is named, not picked", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(
    boardLists({
      located: [],
      filtered: [{ id: 836, name: "Overview BCM risks", location: { projectKey: "BCM" } }],
    }),
  );

  const result = await runEither(listSprints({ server: SITE.server, email: SITE.email, project: "X" }));

  {
    const failure = failureOf(result);
    {
      expect(failure.message).toBe(
        "no board in project X; its filter names Overview BCM risks (836) in BCM — set Board in Settings",
      );
    }
  }
  expect(fetchCalls.some((c) => c.url.pathname.endsWith("/sprint"))).toBe(false);
});

test("several located boards are named, even when the filter would answer one", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(
    boardLists({
      located: [
        { id: 1, name: "Alpha", location: { projectKey: "FF" } },
        { id: 2, name: "Beta", location: { projectKey: "FF" } },
      ],
      filtered: [{ id: 1, name: "Alpha", location: { projectKey: "FF" } }],
    }),
  );

  const result = await runEither(listSprints({ server: SITE.server, email: SITE.email, project: "FF" }));

  {
    const failure = failureOf(result);
    {
      expect(failure.message).toBe("project FF has 2 boards: Alpha (1), Beta (2) — set Board in Settings");
    }
  }
  expect(lookedUp()).toEqual(["projectLocation"]);
});

test("the board list is paged while Jira says there is more", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch((url) => {
    if (url.pathname === "/rest/agile/1.0/board") {
      return url.searchParams.get("startAt") === "0"
        ? json({ values: [{ id: 1, name: "Alpha" }], isLast: false })
        : json({ values: [{ id: 2, name: "Beta" }], isLast: true });
    }
    return text("unexpected", 500);
  });

  const result = await runEither(listSprints({ server: SITE.server, email: SITE.email, project: "PROJ" }));

  // The second page is what makes it ambiguous: one page alone would have picked Alpha.
  {
    const failure = failureOf(result);
    {
      expect(failure.message).toBe("project PROJ has 2 boards: Alpha (1), Beta (2) — set Board in Settings");
    }
  }
  expect(fetchCalls.map((c) => c.url.searchParams.get("startAt"))).toEqual(["0", "1"]);
});

test("the board choice: located boards are trusted as answered, the filter's are not", () => {
  // A project configured by numeric id still takes its located board: it is not re-matched by key.
  expect(chooseLocatedBoard("15686", [{ id: 4210, name: "SBS", location: { projectKey: "SBS" } }])).toEqual({
    id: "4210",
  });
  expect(chooseLocatedBoard("SBS", [])).toBeUndefined();

  // The filter's board in the project itself, by key or id, counts as its own.
  expect(chooseFilteredBoard("SBS", [{ id: 1, name: "A", location: { projectKey: "SBS" } }])).toEqual({
    id: "1",
  });
  expect(
    chooseFilteredBoard("15686", [{ id: 1, name: "A", location: { projectKey: "SBS", projectId: 15686 } }]),
  ).toEqual({ id: "1" });
  // A board located nowhere is kept; another project's is set aside rather than counted.
  expect(
    chooseFilteredBoard("SBS", [
      { id: 1, name: "A" },
      { id: 2, name: "B", location: { projectKey: "OTHER" } },
    ]),
  ).toEqual({ id: "1" });
  expect(chooseFilteredBoard("SBS", [])).toEqual({
    problem: "no board in project SBS — set Board in Settings",
  });
});

test("a lowercase, padded project is sent as its key everywhere", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("case-ws", { project: " proj ", board: "" })];
  stubFetch((url, init) => {
    if (url.pathname === "/rest/agile/1.0/board")
      return json({ values: [{ id: 7, name: "PROJ" }], isLast: true });
    if (url.pathname === "/rest/agile/1.0/board/7/sprint") return json({ values: [] });
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [] });
    if (url.pathname === "/rest/api/3/issue" && init?.method === "POST") return json({ key: "PROJ-1" });
    return text("unexpected", 500);
  });

  const board = await runEffect(boardIssues("case-ws", true));
  await runEffect(createIssue({ summary: "Cased", assignToMe: false, workspace: "case-ws" }));

  expect(board.error).toBeUndefined();
  const call = (path: string): FetchCall => fetchCalls.find((c) => c.url.pathname === path)!;
  expect(call("/rest/agile/1.0/board").url.searchParams.get("projectLocation")).toBe("PROJ");
  expect(call("/rest/api/3/search/jql").url.searchParams.get("jql")).toBe(
    "project = PROJ AND sprint is EMPTY AND statusCategory != Done ORDER BY rank",
  );
  const fields = (
    JSON.parse(call("/rest/api/3/issue").init?.body as string) as { fields: Record<string, unknown> }
  ).fields;
  expect(fields["project"]).toEqual({ key: "PROJ" });
});

test("a project with several boards is asked about rather than guessed, and none is said plainly", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  const site = { server: SITE.server, email: SITE.email, project: "PROJ" };

  stubFetch(() =>
    json({
      values: [
        { id: 1, name: "Alpha" },
        { id: 2, name: "Beta" },
      ],
    }),
  );
  const several = await runEither(listSprints(site));
  {
    const failure = failureOf(several);
    {
      expect(failure.message).toBe("project PROJ has 2 boards: Alpha (1), Beta (2) — set Board in Settings");
    }
  }
  // Nothing was guessed at: the sprints of no board were asked for.
  expect(fetchCalls.some((c) => c.url.pathname.endsWith("/sprint"))).toBe(false);

  stubFetch(() => json({ values: [] }));
  const none = await runEither(listSprints(site));
  {
    const failure = failureOf(none);
    {
      expect(failure.message).toBe("no board in project PROJ — set Board in Settings");
    }
  }
});

test("boardIssues groups sprints and the backlog, filtered to workable types", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("board-ws")];
  stubFetch((url) => {
    if (url.pathname === "/rest/agile/1.0/board/169/sprint") {
      return json({
        values: [
          { id: 1, name: "Sprint 1", state: "active" },
          { id: 2, name: "Sprint 2", state: "future" },
        ],
      });
    }
    if (url.pathname === "/rest/agile/1.0/board/169/sprint/1/issue") {
      return json({
        issues: [
          {
            key: "PROJ-1",
            fields: {
              summary: "One",
              status: { name: "In Progress" },
              assignee: { displayName: "Ada" },
              issuetype: { name: "Story" },
            },
          },
        ],
      });
    }
    if (url.pathname === "/rest/agile/1.0/board/169/sprint/2/issue") {
      return json({
        issues: [{ key: "PROJ-2", fields: { summary: "Two", assignee: null, issuetype: { name: "Bug" } } }],
      });
    }
    if (url.pathname === "/rest/api/3/search/jql") {
      // The backlog is paged: the first page names a token, the second does not.
      return url.searchParams.get("nextPageToken") === "n2"
        ? json({ issues: [{ key: "PROJ-4", fields: { summary: "Four", issuetype: { name: "Story" } } }] })
        : json({
            issues: [{ key: "PROJ-3", fields: { summary: "Three", issuetype: { name: "Epic" } } }],
            nextPageToken: "n2",
          });
    }
    return text(`unexpected ${url.pathname}`, 500);
  });

  const board = await runEffect(boardIssues("board-ws", true));

  expect(board.baseUrl).toBe("https://example.atlassian.net");
  expect(board.error).toBeUndefined();
  // The Epic is a container, not a unit of work, so it is filtered out.
  expect(board.issues.map((i) => i.key).sort()).toEqual(["PROJ-1", "PROJ-2", "PROJ-4"]);
  expect(board.sprints).toEqual(["Sprint 1", "Sprint 2"]);
  const byKey = new Map(board.issues.map((i) => [i.key, i]));
  // The sprint is which query found the issue, which is why it is asserted here.
  expect(byKey.get("PROJ-1")?.sprint).toBe("Sprint 1");
  expect(byKey.get("PROJ-2")?.assignee).toBe("");
  expect(byKey.get("PROJ-4")?.sprint).toBe("");
  expect(fetchCalls.filter((c) => c.url.pathname === "/rest/api/3/search/jql").length).toBe(2);
  // The backlog is scoped to the project: an unscoped query would read the whole site.
  const backlog = fetchCalls.find((c) => c.url.pathname === "/rest/api/3/search/jql")!;
  expect(backlog.url.searchParams.get("jql")).toBe(
    "project = PROJ AND sprint is EMPTY AND statusCategory != Done ORDER BY rank",
  );
});

test("boardIssues answers an error string and still names the base URL when Jira fails", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("board-error-ws")];
  stubFetch(() => text("upstream exploded\nmore", 500, "Server Error"));

  const board = await runEffect(boardIssues("board-error-ws", true));

  // A broken Jira still leaves the page able to say where it is and why it is empty.
  expect(board.baseUrl).toBe("https://example.atlassian.net");
  expect(board.issues).toEqual([]);
  expect(board.sprints).toEqual([]);
  expect(board.error).toBe("jira 500: upstream exploded");
});

test("boardIssues serves a recently read board from its cache without asking again", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("board-cache-ws")];
  stubFetch((url) => {
    if (url.pathname === "/rest/agile/1.0/board/169/sprint") return json({ values: [] });
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [] });
    return text("unexpected", 500);
  });

  await runEffect(boardIssues("board-cache-ws"));
  const afterFirst = fetchCalls.length;
  expect(afterFirst).toBeGreaterThan(0);
  await runEffect(boardIssues("board-cache-ws"));
  expect(fetchCalls.length).toBe(afterFirst);
});

test("boardIssues with force forgets the cached board and asks again", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("board-force-ws")];
  stubFetch((url) => {
    if (url.pathname === "/rest/agile/1.0/board/169/sprint") return json({ values: [] });
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [] });
    return text("unexpected", 500);
  });

  await runEffect(boardIssues("board-force-ws"));
  const afterFirst = fetchCalls.length;
  await runEffect(boardIssues("board-force-ws", true));

  // The refresh drops the cached board first, so the same queries run again rather than the
  // cache answering the demand for fresh data.
  expect(fetchCalls.length).toBeGreaterThan(afterFirst);
});

test("two workspaces on one site do not share a board", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [
    jiraWorkspace("alpha-ws", { board: "1" }),
    jiraWorkspace("beta-ws", { board: "2" }),
  ];
  stubFetch((url) => (url.pathname.endsWith("/sprint") ? json({ values: [] }) : json({ issues: [] })));

  await runEffect(boardIssues("alpha-ws"));
  await runEffect(boardIssues("beta-ws"));

  // The board belongs to the site: a cache key that ignored it would answer the second workspace
  // with the first one's issues.
  expect(fetchCalls.map((c) => c.url.pathname)).toEqual([
    "/rest/agile/1.0/board/1/sprint",
    "/rest/api/3/search/jql",
    "/rest/agile/1.0/board/2/sprint",
    "/rest/api/3/search/jql",
  ]);
});

test("a whole board view looks the board up once", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("lookup-ws", { board: "" })];
  stubFetch((url) => {
    if (url.pathname === "/rest/agile/1.0/board") return json({ values: [{ id: 7, name: "PROJ" }] });
    if (url.pathname === "/rest/agile/1.0/board/7/sprint") {
      return json({
        values: [
          { id: 1, name: "S1", state: "active" },
          { id: 2, name: "S2", state: "active" },
          { id: 3, name: "S3", state: "active" },
        ],
      });
    }
    if (url.pathname.startsWith("/rest/agile/1.0/board/7/sprint/")) return json({ issues: [] });
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [] });
    return text("unexpected", 500);
  });

  const board = await runEffect(boardIssues("lookup-ws", true));

  expect(board.error).toBeUndefined();
  // One lookup for the list and every sprint in it, not one per sprint.
  expect(fetchCalls.filter((c) => c.url.pathname === "/rest/agile/1.0/board").length).toBe(1);
});

// --- createIssue ------------------------------------------------------------------------------

test("createIssue creates the issue, assigns it and returns what the wizard selects", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("create-ws", { assignee: "" })];
  stubFetch((url, init) => {
    const method = init?.method ?? "GET";
    if (url.pathname === "/rest/api/3/myself") return json({ accountId: "acc-me" });
    if (url.pathname === "/rest/api/3/issue" && method === "POST") return json({ key: "PROJ-9" });
    if (url.pathname === "/rest/api/3/issue/PROJ-9/assignee" && method === "PUT") return noContent();
    return text(`unexpected ${method} ${url.pathname}`, 500);
  });

  const issue = await runEffect(
    createIssue({
      summary: "  Fix it  ",
      description: "line one\n\nline two",
      workspace: "create-ws",
    }),
  );

  expect(issue).toEqual({
    key: "PROJ-9",
    summary: "Fix it",
    assignee: "",
    status: "",
    type: "Story",
    sprint: "",
  });

  const post = fetchCalls.find((c) => c.url.pathname === "/rest/api/3/issue")!;
  expect(JSON.parse(post.init?.body as string)).toEqual({
    fields: {
      project: { key: "PROJ" },
      issuetype: { name: "Story" },
      summary: "Fix it",
      // Jira v3 takes a document; one paragraph per line, an empty line an empty paragraph.
      description: {
        type: "doc",
        version: 1,
        content: [
          { type: "paragraph", content: [{ type: "text", text: "line one" }] },
          { type: "paragraph", content: [] },
          { type: "paragraph", content: [{ type: "text", text: "line two" }] },
        ],
      },
    },
  });
  const assign = fetchCalls.find((c) => c.url.pathname.endsWith("/assignee"))!;
  expect(assign.init?.method).toBe("PUT");
  expect(JSON.parse(assign.init?.body as string)).toEqual({ accountId: "acc-me" });
});

test("createIssue skips assignment when asked and omits an empty description", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("create-ws", { assignee: "unused@example.com" })];
  stubFetch((url, init) =>
    url.pathname === "/rest/api/3/issue" && init?.method === "POST"
      ? json({ key: "PROJ-10" })
      : text("unexpected", 500),
  );

  const issue = await runEffect(
    createIssue({
      summary: "Only the issue",
      description: "   ",
      type: "Bug",
      assignToMe: false,
      workspace: "create-ws",
    }),
  );

  expect(issue.type).toBe("Bug");
  // One request and no more: no account lookup, no assignee call.
  expect(fetchCalls.length).toBe(1);
  const fields = (JSON.parse(fetchCalls[0]!.init?.body as string) as { fields: Record<string, unknown> })
    .fields;
  expect(fields["description"]).toBeUndefined();
  expect(fields["issuetype"]).toEqual({ name: "Bug" });
});

test("createIssue assigns a configured account id without looking anything up", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("create-ws", { assignee: "5b10ac8d82e05b22cc7d4ef5" })];
  stubFetch((url, init) => {
    if (url.pathname === "/rest/api/3/issue" && init?.method === "POST") return json({ key: "PROJ-11" });
    if (url.pathname.endsWith("/assignee")) return noContent();
    return text("unexpected", 500);
  });

  await runEffect(createIssue({ summary: "Assign raw", workspace: "create-ws" }));

  // An id never contains "@" or a space, so it is already an account id.
  expect(fetchCalls.some((c) => c.url.pathname === "/rest/api/3/myself")).toBe(false);
  expect(fetchCalls.some((c) => c.url.pathname === "/rest/api/3/user/search")).toBe(false);
  const assign = fetchCalls.find((c) => c.url.pathname.endsWith("/assignee"))!;
  expect(JSON.parse(assign.init?.body as string)).toEqual({ accountId: "5b10ac8d82e05b22cc7d4ef5" });
});

test("createIssue looks up a configured name and assigns the account it finds", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("create-ws", { assignee: "ada@example.com" })];
  stubFetch((url, init) => {
    if (url.pathname === "/rest/api/3/issue" && init?.method === "POST") return json({ key: "PROJ-12" });
    if (url.pathname === "/rest/api/3/user/search")
      return json([{ accountId: "acc-search", displayName: "Ada" }]);
    if (url.pathname.endsWith("/assignee")) return noContent();
    return text("unexpected", 500);
  });

  await runEffect(createIssue({ summary: "Assign email", workspace: "create-ws" }));

  const search = fetchCalls.find((c) => c.url.pathname === "/rest/api/3/user/search")!;
  expect(search.url.searchParams.get("query")).toBe("ada@example.com");
  const assign = fetchCalls.find((c) => c.url.pathname.endsWith("/assignee"))!;
  expect(JSON.parse(assign.init?.body as string)).toEqual({ accountId: "acc-search" });
});

test("createIssue requires a summary, then a site, then a project", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => text("never", 500));

  const noSummary = await runEither(createIssue({ summary: "   " }));
  expect(failureOf(noSummary).message).toBe("summary required");
  expect(fetchCalls.length).toBe(0);

  // Nothing configured: the answer is the site, not the project it cannot reach.
  runtimeConfig().workspaces = [bareWorkspace("bare-ws")];
  const noSite = await runEither(createIssue({ summary: "No site", workspace: "bare-ws" }));
  {
    const failure = failureOf(noSite);
    {
      expect(failure.message).toBe("no Jira server for this workspace — set Server in Settings");
    }
  }
  expect(fetchCalls.length).toBe(0);

  // A site, but no project to create an issue in.
  runtimeConfig().workspaces = [jiraWorkspace("bare-ws", { project: "" })];
  const noProject = await runEither(createIssue({ summary: "No project", workspace: "bare-ws" }));
  {
    const failure = failureOf(noProject);
    {
      expect(failure.message).toBe("no Jira project for this workspace — set Project in Settings");
    }
  }
  expect(fetchCalls.length).toBe(0);
});

// --- moveIssue --------------------------------------------------------------------------------

test("moveIssue finds the transition by name or destination and posts it", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  let transitions: { id: string; name: string; to?: { name?: string } }[] = [];
  stubFetch((url, init) => {
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && (init?.method ?? "GET") === "GET") {
      return json({ transitions });
    }
    if (init?.method === "POST") return noContent();
    return text("unexpected", 500);
  });

  transitions = [{ id: "11", name: "Done", to: { name: "Done" } }];
  await runEffect(moveIssue("PROJ-1", "done", SITE));

  // Some transitions have a workflow name that differs from where they land; both are matched,
  // case-insensitively.
  transitions = [{ id: "31", name: "Start work", to: { name: "In Progress" } }];
  await runEffect(moveIssue("PROJ-1", "IN PROGRESS", SITE));

  const posts = fetchCalls.filter((c) => c.init?.method === "POST");
  expect(posts.length).toBe(2);
  expect(JSON.parse(posts[0]!.init?.body as string)).toEqual({ transition: { id: "11" } });
  expect(JSON.parse(posts[1]!.init?.body as string)).toEqual({ transition: { id: "31" } });
});

test("moveIssue lists the available transitions when the name is not one of them", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() =>
    json({
      transitions: [
        { id: "1", name: "To Do" },
        { id: "2", name: "In Progress" },
      ],
    }),
  );

  const either = await runEither(moveIssue("PROJ-1", "Done", SITE));
  {
    const failure = failureOf(either);
    {
      expect(failure.message).toBe('PROJ-1: cannot move to "Done" from here — available: To Do, In Progress');
    }
  }
  expect(fetchCalls.some((c) => c.init?.method === "POST")).toBe(false);

  stubFetch(() => json({}));
  const none = await runEither(moveIssue("PROJ-1", "Done", SITE));
  {
    const failure = failureOf(none);
    {
      expect(failure.message).toBe('PROJ-1: cannot move to "Done" from here — available: none');
    }
  }
});

test("moving an issue forgets the cached reads, so the new status shows up", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch((url, init) => {
    if (url.pathname === "/rest/api/3/search/jql") {
      return json({
        issues: [
          {
            key: "PROJ-1",
            fields: { summary: "One", status: { name: "In Progress" }, issuetype: { name: "Story" } },
          },
        ],
      });
    }
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions") {
      return (init?.method ?? "GET") === "POST"
        ? noContent()
        : json({ transitions: [{ id: "31", name: "Done" }] });
    }
    return text("unexpected", 500);
  });

  await runEffect(issuesByKeys(["PROJ-1"], SITE));
  const afterFirst = fetchCalls.length;
  await runEffect(issuesByKeys(["PROJ-1"], SITE));
  // The second read is served from the cache.
  expect(fetchCalls.length).toBe(afterFirst);

  await runEffect(moveIssue("PROJ-1", "Done", SITE));

  await runEffect(issuesByKeys(["PROJ-1"], SITE));
  // The move forgets the cached reads: the status we would otherwise keep showing is the one we
  // just changed.
  expect(fetchCalls.length).toBeGreaterThan(afterFirst);
});

// --- Reading issues ---------------------------------------------------------------------------

test("issuesByKeys asks once for a page of keys and maps them", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch((url) =>
    url.pathname === "/rest/api/3/search/jql"
      ? json({
          issues: [
            {
              key: "PROJ-1",
              fields: {
                summary: "One",
                status: { name: "Done" },
                assignee: { displayName: "Ada" },
                issuetype: { name: "Story" },
              },
            },
            { key: "PROJ-2", fields: { summary: "Two" } },
          ],
        })
      : text("unexpected", 500),
  );

  const map = await runEffect(issuesByKeys(["PROJ-1", "PROJ-2"], SITE));

  expect([...map.keys()]).toEqual(["PROJ-1", "PROJ-2"]);
  expect(map.get("PROJ-1")).toEqual({
    key: "PROJ-1",
    summary: "One",
    assignee: "Ada",
    status: "Done",
    type: "Story",
    sprint: "",
  });
  expect(fetchCalls[0]!.url.searchParams.get("jql")).toBe("key in (PROJ-1,PROJ-2)");
});

test("issuesByKeys answers an empty map for no keys and for a failing query", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch(() => text("never", 500));

  expect(await runEffect(issuesByKeys([], SITE))).toEqual(new Map());
  expect(fetchCalls.length).toBe(0);

  // A query that fails is no titles, not a failed page.
  const failed = await runEffect(issuesByKeys(["PROJ-1"], SITE));
  expect(failed.size).toBe(0);
});

test("issueByKey reads one issue and answers undefined when it cannot", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch((url) =>
    url.pathname === "/rest/api/3/issue/PROJ-5"
      ? json({ key: "PROJ-5", fields: { summary: "Five", status: { name: "Done" } } })
      : text("not found", 404),
  );
  expect(await runEffect(issueByKey("PROJ-5", SITE))).toEqual({
    key: "PROJ-5",
    summary: "Five",
    assignee: "",
    status: "Done",
    type: "",
    sprint: "",
  });

  expect(await runEffect(issueByKey("PROJ-404", SITE))).toBeUndefined();
});

// --- accountId --------------------------------------------------------------------------------

test("accountId asks for the token's own account when nothing is configured", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  stubFetch((url) =>
    url.pathname === "/rest/api/3/myself" ? json({ accountId: "acc-me" }) : text("unexpected", 500),
  );
  expect(await runEffect(accountId("   ", SITE))).toBe("acc-me");

  // A token with no readable account id is no account to assign to.
  stubFetch((url) => (url.pathname === "/rest/api/3/myself" ? json({}) : text("unexpected", 500)));
  expect(await runEffect(accountId("", SITE))).toBeUndefined();
});

test("accountId passes an id through and searches for a name or email", async () => {
  setEnv("JIRA_API_TOKEN", "secret");

  stubFetch(() => text("never", 500));
  expect(await runEffect(accountId("5b10ac8d82e05b22cc7d4ef5", SITE))).toBe("5b10ac8d82e05b22cc7d4ef5");
  expect(fetchCalls.length).toBe(0);

  stubFetch((url) =>
    url.pathname === "/rest/api/3/user/search"
      ? json([{ accountId: "acc-search" }])
      : text("unexpected", 500),
  );
  expect(await runEffect(accountId("Ada Lovelace", SITE))).toBe("acc-search");
  expect(fetchCalls[0]!.url.searchParams.get("query")).toBe("Ada Lovelace");

  // No match at all is no account, not the first arbitrary one.
  stubFetch((url) => (url.pathname === "/rest/api/3/user/search" ? json([]) : text("unexpected", 500)));
  expect(await runEffect(accountId("nobody@example.com", SITE))).toBeUndefined();
});

// --- The wizard's routes ----------------------------------------------------------------------

const getIssues = jiraExtension.routes!.find((route) => route.method === "GET")!;
const postIssues = jiraExtension.routes!.find((route) => route.method === "POST")!;

test("an unconfigured Jira leaves the wizard's table empty, and still usable", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [bareWorkspace("bare-ws")];
  stubFetch(() => text("never", 500));

  const response = await runEffect(getIssues.handler(new Request("http://x/issues?workspace=bare-ws")));

  // A page, not a failure: the step renders this beside an empty table and lets you type an id.
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    issues: [],
    sprints: [],
    error: "no Jira server for this workspace — set Server in Settings",
  });
  expect(fetchCalls.length).toBe(0);
});

test("the wizard's create route refuses an empty summary and reports an unconfigured site", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [bareWorkspace("bare-ws")];
  stubFetch(() => json({ key: "PROJ-1" }));

  const empty = await runEffect(
    postIssues.handler(
      new Request("http://x/issues", { method: "POST", body: JSON.stringify({ workspace: "bare-ws" }) }),
    ),
  );
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: "summary required" });
  expect(fetchCalls.length).toBe(0);

  // A good summary against a workspace with no site fails the request, and says why.
  const either = await runEither(
    postIssues.handler(
      new Request("http://x/issues", {
        method: "POST",
        body: JSON.stringify({ summary: "An issue", workspace: "bare-ws" }),
      }),
    ),
  );
  {
    const failure = failureOf(either);
    {
      expect(failure._tag).toBe("BadRequestError");
      expect(failure.message).toBe("no Jira server for this workspace — set Server in Settings");
    }
  }
  expect(fetchCalls.length).toBe(0);
});

// --- shared vocabulary ------------------------------------------------------------------------

test("ticketOf reads the extension's own bag", () => {
  expect(ticketOf({ ...change(), extensions: { jira: { key: "PROJ-1" } } })).toBe("PROJ-1");
  // An empty bag carries no key.
  expect(ticketOf({ ...change(), extensions: { jira: {} } })).toBeUndefined();
  expect(ticketOf(change())).toBeUndefined();
});

// --- the link route --------------------------------------------------------------------------

const putLink = jiraExtension.routes!.find((route) => route.method === "PUT")!;

/** The link route's effect, run as the dispatcher runs it: every capability provided, with the
 * extension's name bound to its `ExtensionStore`. */
const runLink = <A, E>(effect: Effect.Effect<A, E, Capabilities>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, capabilitiesLayer(workspaceById(undefined), "jira")));

/** The same, capturing a refusal instead of rejecting with it. */
const runLinkEither = <A, E>(effect: Effect.Effect<A, E, Capabilities>): Promise<Result.Result<A, E>> =>
  Effect.runPromise(
    Effect.result(Effect.provide(effect, capabilitiesLayer(workspaceById(undefined), "jira"))),
  );

test("the link route repoints a change", async () => {
  using errors = captureErrors();
  await runEffect(
    createChange({
      id: "PROJ-LINK",
      state: "Ideation",
      checkouts: checkoutsOf([]),
      extensions: { jira: { key: "PROJ-1" } },
    }),
  );

  const response = await runLink(
    putLink.handler(
      new Request("http://x/link", { method: "PUT", body: JSON.stringify({ key: "PROJ-2" }) }),
      { id: "PROJ-LINK" },
    ),
  );
  expect(response.status).toBe(200);
  const updated = (await response.json()) as Change;
  expect(updated.extensions).toEqual({ jira: { key: "PROJ-2" } });
  expect(ticketOf(updated)).toBe("PROJ-2");

  // On disk, where the next read looks.
  expect(ticketOf((await runEffect(readChange("PROJ-LINK")))!)).toBe("PROJ-2");
  // The ticket could not be assigned, and that did not stop the link.
  expect(errors.lines).toEqual([
    "could not assign PROJ-2: no Jira server for this workspace — set Server in Settings",
  ]);
});

test("the link route refuses a finished change: its completion already moved its ticket", async () => {
  const created = await runEffect(
    createChange({
      id: "PROJ-LINK-DONE",
      state: "Ideation",
      checkouts: checkoutsOf([]),
      extensions: { jira: { key: "PROJ-1" } },
    }),
  );
  await runEffect(writeChange({ ...created, state: "Completed", completedAt: "2026-01-02T00:00:00.000Z" }));

  const either = await runLinkEither(
    putLink.handler(
      new Request("http://x/link", { method: "PUT", body: JSON.stringify({ key: "PROJ-2" }) }),
      { id: "PROJ-LINK-DONE" },
    ),
  );
  {
    const failure = failureOf(either);
    {
      expect(failure._tag).toBe("BadRequestError");
    }
  }
  // The link stands as it was.
  expect(ticketOf((await runEffect(readChange("PROJ-LINK-DONE")))!)).toBe("PROJ-1");
});

test("the link route 404s an unknown change and refuses a body with no key", async () => {
  const missing = await runLinkEither(
    putLink.handler(
      new Request("http://x/link", { method: "PUT", body: JSON.stringify({ key: "PROJ-2" }) }),
      { id: "PROJ-LINK-GONE" },
    ),
  );
  expect(Result.isFailure(missing) && missing.failure._tag).toBe("NotFoundError");

  await runEffect(createChange({ id: "PROJ-LINK-KEY", state: "Ideation", checkouts: checkoutsOf([]) }));
  const blank = await runLinkEither(
    putLink.handler(new Request("http://x/link", { method: "PUT", body: JSON.stringify({ key: "   " }) }), {
      id: "PROJ-LINK-KEY",
    }),
  );
  expect(Result.isFailure(blank) && blank.failure._tag).toBe("BadRequestError");
});

// --- assign when linked, sprint when started ----------------------------------------------------

const ticketed = (): Change => change({ extensions: { jira: { key: "PROJ-1" } } });

/** The endpoints the start move walks, scripted: the account, the assign, the status read and
 * transition, the backlog question, the active sprints, and the move into one. */
const startStub = (options: {
  readonly backlog?: boolean;
  readonly sprints?: { id: number; name: string; state: string; startDate?: string | null }[];
  readonly sprintMoveStatus?: number;
}): void =>
  stubFetch((url, init) => {
    const method = init?.method ?? "GET";
    if (url.pathname === "/rest/api/3/myself") return json({ accountId: "acc-me" });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/assignee" && method === "PUT") return noContent();
    if (url.pathname === "/rest/api/3/issue/PROJ-1" && method === "GET")
      return json({ key: "PROJ-1", fields: { status: { name: "To Do" }, summary: "Fix it" } });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && method === "GET")
      return json({ transitions: [{ id: "31", name: "Start work", to: { name: "In Progress" } }] });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && method === "POST") return noContent();
    if (url.pathname === "/rest/api/3/search/jql")
      return json({ issues: options.backlog === false ? [] : [{ key: "PROJ-1" }] });
    if (url.pathname === "/rest/agile/1.0/board/169/sprint") return json({ values: options.sprints ?? [] });
    // Jira's move endpoint is singular /issue; the plural /issues route does not exist.
    if (/^\/rest\/agile\/1\.0\/sprint\/\d+\/issue$/.test(url.pathname) && method === "POST")
      return options.sprintMoveStatus && options.sprintMoveStatus >= 400
        ? text("sprint refused", options.sprintMoveStatus)
        : noContent();
    return text(`unexpected ${method} ${url.pathname}`, 404);
  });

test("a linked ticket is assigned to me from the moment it is linked", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("assign-ws", { assignee: "" })];
  startStub({});

  const result = await runEffect(assignIssue(ticketed()));
  expect(result.detail).toBe("assigned to me");
  const assign = fetchCalls.find((c) => c.url.pathname.endsWith("/assignee"))!;
  expect(assign.init?.method).toBe("PUT");
  // "Me" is the token's own account when nothing is configured.
  expect(JSON.parse(assign.init?.body as string)).toEqual({ accountId: "acc-me" });

  // A change with no linked ticket is nothing to assign, and asks Jira nothing.
  fetchCalls.length = 0;
  const none = await runEffect(assignIssue(change()));
  expect(none.detail).toBe("no issue linked");
  expect(fetchCalls.length).toBe(0);

  // And the glue reports no jira step at all for a ticketless change — creation and start say
  // the same thing: nothing to do is no step, not a step that did nothing.
  fetchCalls.length = 0;
  expect(await runEffect(assignTicketOnCreate(change()))).toEqual([]);
  expect(await runEffect(startTicket(change()))).toEqual([]);
  expect(fetchCalls.length).toBe(0);
});

test("creation reports a failed assignment instead of failing", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("assign-fail-ws", { assignee: "" })];
  stubFetch((url, init) =>
    url.pathname === "/rest/api/3/myself" && (init?.method ?? "GET") === "GET"
      ? json({ accountId: "acc-me" })
      : text("assignee refused", 500),
  );

  // The change is written either way: the ticket step reports under its name and never throws
  // the creation away.
  const reports = await runEffect(assignTicketOnCreate(ticketed()));
  expect(reports).toHaveLength(1);
  expect(reports[0]!.integration).toBe("jira");
  expect(reports[0]!.ok).toBe(false);
  expect(reports[0]!.error).toContain("assignee refused");
});

test("a start move leaves a ticket that is already done alone", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("done-guard-ws", { assignee: "" })];
  stubFetch((url, init) => {
    const method = init?.method ?? "GET";
    if (url.pathname === "/rest/api/3/issue/PROJ-1" && method === "GET")
      return json({ key: "PROJ-1", fields: { status: { name: "Done" }, summary: "Fix it" } });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && method === "GET")
      return json({ transitions: [{ id: "31", name: "Start work", to: { name: "In Progress" } }] });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/assignee" && method === "PUT") return noContent();
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [] });
    if (url.pathname === "/rest/agile/1.0/board/169/sprint") return json({ values: [] });
    return text(`unexpected ${method} ${url.pathname}`, 404);
  });

  const result = await runEffect(moveIssueOnStart(ticketed()));
  expect(result.detail).toBe("Done · already done");
  // Neither moved back nor reassigned: a late start move must not touch a finished ticket.
  expect(
    fetchCalls.some((call) => call.url.pathname.endsWith("/transitions") && call.init?.method === "POST"),
  ).toBe(false);
  expect(
    fetchCalls.some((call) => call.url.pathname.endsWith("/assignee") && call.init?.method === "PUT"),
  ).toBe(false);
});

test("a later start move does not undo a completed ticket's done move", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("done-order-ws", { assignee: "" })];
  let status = "To Do";
  const posts: string[] = [];
  stubFetch((url, init) => {
    const method = init?.method ?? "GET";
    if (url.pathname === "/rest/api/3/issue/PROJ-1" && method === "GET")
      return json({ key: "PROJ-1", fields: { status: { name: status }, summary: "Fix it" } });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/assignee" && method === "PUT") return noContent();
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && method === "GET")
      return json({
        transitions: [
          { id: "31", name: "Start work", to: { name: "In Progress" } },
          { id: "41", name: "Done", to: { name: "Done" } },
        ],
      });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && method === "POST") {
      const id = (JSON.parse(String(init?.body)) as { transition: { id: string } }).transition.id;
      posts.push(id);
      status = id === "31" ? "In Progress" : id === "41" ? "Done" : status;
      return noContent();
    }
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [] });
    if (url.pathname === "/rest/agile/1.0/board/169/sprint") return json({ values: [] });
    return text(`unexpected ${method} ${url.pathname}`, 404);
  });

  // The completion's done move lands in the window before the record says so; the late start move
  // must see the ticket as done and leave it there.
  await runEffect(moveIssueOnComplete(ticketed()));
  expect(status).toBe("Done");
  const start = await runEffect(moveIssueOnStart(ticketed()));
  expect(start.detail).toBe("Done · already done");
  // Repeating the done move is a no-op, not a failure for a ticket that is already right.
  await runEffect(moveIssueOnComplete(ticketed()));
  expect(posts).toEqual(["41"]);
  expect(status).toBe("Done");
});

test("leaving Ideation takes a backlog ticket into the active sprint with the latest start date", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("start-ws", { assignee: "" })];
  startStub({
    sprints: [
      { id: 1, name: "Sprint 1", state: "active", startDate: "2026-01-01T00:00:00.000Z" },
      { id: 2, name: "Sprint 2", state: "active", startDate: "2026-02-04T00:00:00.000Z" },
      { id: 3, name: "Sprint 3", state: "active", startDate: "2026-02-01T00:00:00.000Z" },
    ],
  });

  const result = await runEffect(moveIssueOnStart(ticketed()));
  expect(result.detail).toBe("In Progress · moved to Sprint 2");

  const moved = fetchCalls.find((c) => c.url.pathname === "/rest/agile/1.0/sprint/2/issue")!;
  expect(moved).toBeDefined();
  expect(moved.init?.method).toBe("POST");
  expect(JSON.parse(moved.init?.body as string)).toEqual({ issues: ["PROJ-1"] });
  expect(fetchCalls.some((c) => c.url.pathname.endsWith("/issues"))).toBe(false);
  // Only active sprints were candidates.
  const listed = fetchCalls.find((c) => c.url.pathname === "/rest/agile/1.0/board/169/sprint")!;
  expect(listed.url.searchParams.get("state")).toBe("active");
  // The transition went too.
  const transition = fetchCalls.find(
    (c) => c.url.pathname.endsWith("/transitions") && c.init?.method === "POST",
  )!;
  expect(JSON.parse(transition.init?.body as string)).toEqual({ transition: { id: "31" } });
});

test("leaving Ideation moves the ticket, and moving between other phases does not", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("phase-ws", { assignee: "" })];
  startStub({ sprints: [{ id: 2, name: "Sprint 2", state: "active" }] });
  const { changeRoutes } = await import("../src/change/routes.ts");
  await runEffect(
    createChange({
      id: "PROJ-PHASE",
      state: "Ideation",
      workspace: "phase-ws",
      extensions: { jira: { key: "PROJ-1" } },
      checkouts: checkoutsOf([]),
    }),
  );
  const patch = async (state: string): Promise<Response> =>
    callGuarded(changeRoutes, "PATCH", "/api/changes/:id", {
      params: { id: "PROJ-PHASE" },
      body: { state },
    });
  const transitioned = (): boolean =>
    fetchCalls.some((call) => call.url.pathname.endsWith("/transitions") && call.init?.method === "POST");

  // Ideation leaving for *any* non-terminal phase is where the work starts: the ticket moves.
  const blocked = await patch("Blocked");
  expect(blocked.status).toBe(200);
  expect(((await blocked.json()) as Change).state).toBe("Blocked");
  expect(transitioned()).toBe(true);
  // The departure is recorded as the durable fact that makes the move one-shot.
  const startedAt = (await runEffect(readChange("PROJ-PHASE")))?.startedAt;
  expect(startedAt).toBeDefined();

  // Between the other manual phases the ticket stays exactly where it is.
  fetchCalls.length = 0;
  expect((await patch("Verification")).status).toBe(200);
  expect(fetchCalls).toEqual([]);

  // Coming back to Ideation and leaving again is a plain phase change: the ticket already
  // started, so it is not reassigned and an advanced ticket is not dragged backwards. Asking
  // Jira nothing at all is the strongest form of that.
  expect((await patch("Ideation")).status).toBe(200);
  fetchCalls.length = 0;
  expect((await patch("Implementation")).status).toBe(200);
  expect(fetchCalls).toEqual([]);
  expect((await runEffect(readChange("PROJ-PHASE")))?.startedAt).toBe(startedAt!);
});

test("a PATCH that loses the race is refused and moves no ticket", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("patch-race-ws", { assignee: "" })];
  startStub({ sprints: [{ id: 2, name: "Sprint 2", state: "active" }] });
  const { patchChange } = await import("../src/change/routes.ts");
  await runEffect(
    createChange({
      id: "PROJ-PATCHRACE",
      state: "Ideation",
      workspace: "patch-race-ws",
      extensions: { jira: { key: "PROJ-1" } },
      checkouts: checkoutsOf([]),
    }),
  );
  // Both edits are decided on the same read, which is the state two concurrent PATCHes are in.
  const observed = (await runEffect(readChange("PROJ-PATCHRACE")))!;
  const winner = await runEffect(patchChange(observed, { state: "Implementation" }));
  expect(winner.state).toBe("Implementation");
  expect(winner.startedAt).toBeDefined();
  // The answer is the record that won, carrying the revision the write gave it.
  expect(winner.revision).toBe((observed.revision ?? 0) + 1);
  expect((await runEffect(readChange("PROJ-PATCHRACE")))?.revision).toBe(winner.revision);
  const afterWinner = fetchCalls.length;

  const loser = await runEffect(patchChange(observed, { state: "Blocked" }).pipe(Effect.result));
  expect(Result.isFailure(loser)).toBe(true);
  if (Result.isFailure(loser)) {
    expect(loser.failure._tag).toBe("ConflictError");
    expect((loser.failure as { message: string }).message).toContain("changed since it was read");
  }
  // The losing edit wrote nothing and moved no ticket: no Jira call at all.
  expect(fetchCalls.length).toBe(afterWinner);
  const after = await runEffect(readChange("PROJ-PATCHRACE"));
  expect(after?.state).toBe("Implementation");
  expect(after?.startedAt).toBe(winner.startedAt);
});

test("a change created in a working phase never moves its ticket on an Ideation round-trip", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("born-started-ws", { assignee: "" })];
  startStub({ sprints: [{ id: 2, name: "Sprint 2", state: "active" }] });
  const { patchChange } = await import("../src/change/routes.ts");
  const created = await runEffect(
    createChange({
      id: "PROJ-BORNSTARTED",
      state: "Implementation",
      workspace: "born-started-ws",
      extensions: { jira: { key: "PROJ-1" } },
      checkouts: checkoutsOf(["/repos/born-started"]),
    }),
  );
  // The fact is recorded at creation: work created in a working phase has started.
  expect(created.startedAt).toBeDefined();
  fetchCalls.length = 0;

  const idea = await runEffect(patchChange(created, { state: "Ideation" }));
  expect(idea.state).toBe("Ideation");
  expect(idea.startedAt).toBe(created.startedAt);
  const working = await runEffect(patchChange(idea, { state: "Implementation" }));
  expect(working.state).toBe("Implementation");
  // Neither departure from Ideation asks Jira anything: the ticket is not reassigned, and an
  // advanced one is not dragged back.
  expect(fetchCalls).toEqual([]);
});

test("a change cancelled as an idea still moves its ticket when it finally starts", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("cancel-idea-ws", { assignee: "" })];
  startStub({ sprints: [{ id: 2, name: "Sprint 2", state: "active" }] });
  const { patchChange } = await import("../src/change/routes.ts");
  const idea = await runEffect(
    createChange({
      id: "PROJ-CANCELIDEA",
      state: "Ideation",
      workspace: "cancel-idea-ws",
      extensions: { jira: { key: "PROJ-1" } },
      checkouts: checkoutsOf([]),
    }),
  );
  const cancelled = await runCancel(idea);
  expect("change" in cancelled).toBe(true);
  const archived = (await runEffect(readChange("PROJ-CANCELIDEA")))!;
  expect(archived.state).toBe("Cancelled");
  expect(archived.cancelledFrom).toBe("Ideation");
  expect(archived.startedAt).toBeUndefined();

  // A title edit on the cancelled record must not stamp the fact: a finished record proves
  // nothing about the work having started.
  const renamed = await runEffect(patchChange(archived, { title: "Still just an idea" }));
  expect(renamed.startedAt).toBeUndefined();

  const reopened = await runEffect(reopenChange(renamed));
  expect(reopened.change.state).toBe("Ideation");
  expect(reopened.change.startedAt).toBeUndefined();

  // Now the first real departure moves the ticket — exactly once.
  fetchCalls.length = 0;
  const started = await runEffect(patchChange(reopened.change, { state: "Implementation" }));
  expect(started.state).toBe("Implementation");
  const transitions = fetchCalls.filter(
    (call) => call.url.pathname.endsWith("/transitions") && call.init?.method === "POST",
  );
  expect(transitions).toHaveLength(1);
  const assigned = fetchCalls.filter(
    (call) => call.url.pathname.endsWith("/assignee") && call.init?.method === "PUT",
  );
  expect(assigned).toHaveLength(1);
});

test("a start move that lands after a completion leaves the ticket in its done status", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("move-race-ws", { assignee: "" })];
  let status = "To Do";
  const transitions: string[] = [];
  let startPosted!: () => void;
  const startInFlight = new Promise<void>((resolve) => {
    startPosted = resolve;
  });
  let releaseStart!: () => void;
  const startHeld = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  stubFetch((url, init) => {
    const method = init?.method ?? "GET";
    if (url.pathname === "/rest/api/3/myself") return json({ accountId: "acc-me" });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/assignee" && method === "PUT") return noContent();
    if (url.pathname === "/rest/api/3/issue/PROJ-1" && method === "GET")
      return json({ key: "PROJ-1", fields: { status: { name: status }, summary: "Fix it" } });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && method === "GET")
      return json({
        transitions: [
          { id: "31", name: "Start work", to: { name: "In Progress" } },
          { id: "41", name: "Done", to: { name: "Done" } },
        ],
      });
    if (url.pathname === "/rest/api/3/issue/PROJ-1/transitions" && method === "POST") {
      const id = (JSON.parse(String(init?.body)) as { transition: { id: string } }).transition.id;
      transitions.push(id);
      if (id === "31") {
        // The start move is in flight; the completion's done move lands while it is held.
        startPosted();
        return startHeld.then(() => {
          status = "In Progress";
          return noContent();
        });
      }
      status = id === "41" ? "Done" : status;
      return noContent();
    }
    if (url.pathname === "/rest/api/3/search/jql") return json({ issues: [] });
    if (url.pathname === "/rest/agile/1.0/board/169/sprint") return json({ values: [] });
    return text(`unexpected ${method} ${url.pathname}`, 404);
  });
  const { patchChange } = await import("../src/change/routes.ts");
  await runEffect(
    createChange({
      id: "PROJ-MOVERACE",
      state: "Ideation",
      workspace: "move-race-ws",
      extensions: { jira: { key: "PROJ-1" } },
      checkouts: checkoutsOf([]),
    }),
  );
  const observed = (await runEffect(readChange("PROJ-MOVERACE")))!;
  const moving = runEffect(patchChange(observed, { state: "Implementation" }));
  await startInFlight;
  // The phase write landed; the ticket move is still in flight. A completion lands meanwhile.
  const current = (await runEffect(readChange("PROJ-MOVERACE")))!;
  expect(current.state).toBe("Implementation");
  const completed = await runEffect(completeChange(current));
  expect(completed._tag).toBe("Done");

  releaseStart();
  await moving;
  // The start move ran last in Jira's order, but the record was authoritative: the ticket ends in
  // its done status, not in the start one.
  expect(status).toBe("Done");
  expect(transitions).toEqual(["31", "41", "41"]);
  expect((await runEffect(readChange("PROJ-MOVERACE")))?.state).toBe("Completed");
});

test("a failing ticket system does not fail the phase change", async () => {
  using errors = captureErrors();
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("phase-fail-ws", { assignee: "" })];
  stubFetch(() => text("boom", 500));
  const { changeRoutes } = await import("../src/change/routes.ts");
  await runEffect(
    createChange({
      id: "PROJ-PHASEFAIL",
      state: "Ideation",
      workspace: "phase-fail-ws",
      extensions: { jira: { key: "PROJ-1" } },
      checkouts: checkoutsOf([]),
    }),
  );
  const response = await callGuarded(changeRoutes, "PATCH", "/api/changes/:id", {
    params: { id: "PROJ-PHASEFAIL" },
    body: { state: "Implementation" },
  });
  // Non-fatal: the record moved, and the ticket trouble is logged rather than thrown.
  expect(response.status).toBe(200);
  expect(((await response.json()) as Change).state).toBe("Implementation");
  expect((await runEffect(readChange("PROJ-PHASEFAIL")))?.state).toBe("Implementation");
  expect(errors.lines).toEqual(["could not move the ticket for PROJ-PHASEFAIL: jira 500: boom"]);
});

test("only a backlog ticket moves: one already in a sprint stays put", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("start-sprinted-ws", { assignee: "" })];
  startStub({ backlog: false, sprints: [{ id: 5, name: "Sprint 5", state: "active" }] });

  const result = await runEffect(moveIssueOnStart(ticketed()));
  expect(result.detail).toBe("In Progress · left in its sprint");
  expect(fetchCalls.some((c) => c.url.pathname.includes("/sprint/5/issue"))).toBe(false);
});

test("with no active sprint the ticket stays in the backlog, and that is not a failure", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("no-sprint-ws", { assignee: "" })];
  startStub({ sprints: [] });

  const result = await runEffect(moveIssueOnStart(ticketed()));
  expect(result.detail).toBe("In Progress · left in the backlog: no active sprint");
  expect(fetchCalls.some((c) => c.init?.method === "POST" && c.url.pathname.includes("/sprint/"))).toBe(
    false,
  );
});

test("a failed sprint move says what happened after the status moved", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("sprint-fail-ws", { assignee: "" })];
  startStub({ sprints: [{ id: 2, name: "Sprint 2", state: "active" }], sprintMoveStatus: 500 });

  await expect(runEffect(moveIssueOnStart(ticketed()))).rejects.toThrow(
    /is In Progress, but the sprint move failed/,
  );
  // The transition is the move that matters, and it happened.
  expect(fetchCalls.some((c) => c.url.pathname.endsWith("/transitions") && c.init?.method === "POST")).toBe(
    true,
  );
});

test("equal start dates fall to the later sprint id", async () => {
  setEnv("JIRA_API_TOKEN", "secret");
  runtimeConfig().workspaces = [jiraWorkspace("tie-ws", { assignee: "" })];
  startStub({
    sprints: [
      { id: 7, name: "Older id", state: "active", startDate: "2026-02-01T00:00:00.000Z" },
      { id: 9, name: "Newer id", state: "active", startDate: "2026-02-01T00:00:00.000Z" },
    ],
  });

  const moved = await runEffect(
    moveIssueToActiveSprint("PROJ-1", siteOfWorkspace(runtimeConfig(), jiraWorkspace("tie-ws"))),
  );
  expect(moved.detail).toBe("moved to Newer id");
});
