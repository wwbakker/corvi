import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Duration, Effect, Exit } from "effect";

import type {
  BrowserOpenedDto,
  BrowserPendingReadsDto,
  BrowserReadReplyDto,
  BrowserReadResultDto,
} from "@corvi/contracts/browser";

import {
  answerBrowserRead,
  BROWSER_CAPTURES_DIR,
  pendingBrowserReads,
  readBrowserTab,
} from "../src/browser/server/reads.ts";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

/**
 * An agent reading a browser tab: the server holds the read until a window showing the change
 * answers it. Here the window is the test, answering as the app's page would
 * (packages/ui-corvi/src/browser/client/useBrowserReads.ts).
 */

/** A one-pixel PNG. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let tmp: string;

beforeAll(async () => {
  tmp = await testTempDir("browser-reads");
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** Start a read and answer it, as a window would, once it is announced. */
const answered = (
  reply: BrowserReadReplyDto | null,
  kind: "screenshot" | "text",
  directory = tmp,
): Promise<Exit.Exit<BrowserReadResultDto, unknown>> =>
  Effect.runPromiseExit(
    readBrowserTab({
      changeId: "C-1",
      directory,
      tab: "b1",
      kind,
      timeout: Duration.millis(200),
      announce: () => {
        const [read] = pendingBrowserReads("C-1");
        if (read === undefined || reply === null) return;
        queueMicrotask(() => {
          void Effect.runPromise(answerBrowserRead("C-1", read.request, reply)).then(async (taken) => {
            expect(taken).toBe(true);
            // A second answer, from another window, is not taken.
            expect(await Effect.runPromise(answerBrowserRead("C-1", read.request, reply))).toBe(false);
          });
        });
      },
    }),
  );

test("a page's text comes back as the window read it", async () => {
  const text = {
    kind: "text",
    url: "http://localhost:3000/",
    title: "Dev",
    text: "Hi",
    truncated: false,
  } as const;
  const exit = await answered(text, "text");
  expect(exit).toEqual(Exit.succeed(text));
  // Answered, the read is no longer waiting.
  expect(pendingBrowserReads("C-1")).toEqual([]);
});

test("a screenshot is saved in the change's directory, and only the newest are kept", async () => {
  const folder = join(tmp, BROWSER_CAPTURES_DIR);
  await mkdir(folder, { recursive: true });
  for (let i = 0; i < 25; i++)
    await writeFile(join(folder, `2000-01-01T00-00-${String(i).padStart(2, "0")}-b1.png`), "");
  const exit = await answered({ kind: "screenshot", url: "http://localhost:3000/", png: PNG }, "screenshot");
  if (!Exit.isSuccess(exit) || exit.value.kind !== "screenshot")
    throw new Error(`not saved: ${String(exit)}`);
  expect((await readFile(exit.value.path)).toString("base64")).toBe(PNG);
  const kept = await readdir(folder);
  expect(kept.length).toBe(20);
  expect(kept).toContain(exit.value.path.slice(folder.length + 1));
});

test("a window that refuses says why; no window says to open the change in the app", async () => {
  const refused = await answered({ kind: "refused", reason: "not a loopback page" }, "text");
  expect(JSON.stringify(refused)).toContain("not a loopback page");
  expect(JSON.stringify(refused)).toContain("BadRequestError");
  const nobody = await answered(null, "screenshot");
  expect(JSON.stringify(nobody)).toContain("open this change in the Corvi app");
  expect(JSON.stringify(nobody)).toContain("ConflictError");
  expect(pendingBrowserReads("C-1")).toEqual([]);
});

test("the routes: an agent's read waits, a page lists it and answers, the agent gets the answer", async () => {
  const root = await testTempDir("browser-reads-routes");
  const { server, url } = await startTestServer(root);
  try {
    const call = async <T>(
      method: string,
      path: string,
      body?: unknown,
    ): Promise<{ status: number; json: T }> => {
      const response = await fetch(`${url}/api/changes/READ-1${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, json: (await response.json()) as T };
    };
    const created = await fetch(`${url}/api/changes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "READ-1", state: "Ideation" }),
    });
    expect(created.status).toBe(201);
    const { json: opened } = await call<BrowserOpenedDto>("POST", "/browser", { url: "localhost:3000" });

    // A tab the change does not have is not waited for.
    expect((await call("POST", "/browser/b9/read", { kind: "text" })).status).toBe(404);

    const reading = call<BrowserReadResultDto>("POST", `/browser/${opened.tab.id}/read`, { kind: "text" });
    let waiting: BrowserPendingReadsDto = { reads: [] };
    for (let tries = 0; waiting.reads.length === 0 && tries < 100; tries++) {
      waiting = (await call<BrowserPendingReadsDto>("GET", "/browser/reads")).json;
      if (waiting.reads.length === 0) await Bun.sleep(20);
    }
    const [read] = waiting.reads;
    expect(read).toMatchObject({ tab: opened.tab.id, kind: "text" });
    const reply = {
      kind: "text",
      url: "http://localhost:3000/",
      title: "Dev",
      text: "Hello",
      truncated: false,
    } as const;
    const answer = await call<{ taken: boolean }>("POST", `/browser/reads/${read?.request}`, reply);
    expect(answer.json.taken).toBe(true);
    expect(await reading).toEqual({ status: 200, json: reply });
    expect((await call<BrowserPendingReadsDto>("GET", "/browser/reads")).json.reads).toEqual([]);
  } finally {
    await stopTestServer(server, root);
    await rm(root, { recursive: true, force: true });
  }
});
