/** The file API over named roots: what each call sends — verb, path, query and body — for every
 * kind of root, and the context it runs as, the same for reads and writes. */
import { expect, test } from "bun:test";

import type { FileRootRef } from "@corvi/contracts/files";

import { makeCorviClient } from "../src/index.ts";

type Sent = { readonly method: string; readonly path: string; readonly body?: unknown };

/** A client whose server answers what the path asks for, and keeps what was sent. */
const scripted = (): { client: ReturnType<typeof makeCorviClient>; sent: Sent[] } => {
  const sent: Sent[] = [];
  const answer = (path: string): unknown => {
    if (path.startsWith("/files/list")) return { entries: [] };
    if (path.startsWith("/files/all")) return { files: ["a.md"], truncated: false };
    if (path.startsWith("/files/read")) return { _tag: "Text", text: "x", revision: "r1", bytes: 1 };
    if (path.startsWith("/files/save")) return { revision: "r2" };
    if (path.startsWith("/files/deletion"))
      return { file: "a.md", kind: "file", files: 1, lost: [], lostCount: 0, revision: "d1" };
    if (path.startsWith("/files?")) return {};
    return { file: "b.md" };
  };
  const client = makeCorviClient({
    baseUrl: "http://x",
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = `${url.pathname.replace(/^\/api/, "")}${url.search}`;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      sent.push({ method: init?.method ?? "GET", path, ...(body === undefined ? {} : { body }) });
      return Response.json(answer(path));
    },
  });
  return { client, sent };
};

const CHANGE: FileRootRef = { _tag: "change", change: "c1" };
const CHECKOUT: FileRootRef = { _tag: "checkout", change: "c1", repo: "/repos/a b" };
const WORKSPACE: FileRootRef = { _tag: "workspace", workspace: "ws-a" };
const BUILTIN: FileRootRef = { _tag: "builtin" };

test("every root is named in the query of a read, with the context it runs as", async () => {
  const { client, sent } = scripted();
  const files = client.files.within("client");
  await files.list(CHANGE, "notes");
  await files.list(CHECKOUT, "");
  await files.all(BUILTIN);
  expect(await files.read(WORKSPACE, "x.md")).toMatchObject({ _tag: "Text", revision: "r1" });
  expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
    "GET /files/list?root=change&change=c1&dir=notes&workspace=client",
    "GET /files/list?root=checkout&change=c1&repo=%2Frepos%2Fa+b&dir=&workspace=client",
    "GET /files/all?root=builtin&workspace=client",
    // A workspace root runs as its own workspace, whatever the client was asked for.
    "GET /files/read?root=workspace&workspace=ws-a&file=x.md",
  ]);
});

test("writes carry the root in the body, and run as the same context a read would", async () => {
  const { client, sent } = scripted();
  const files = client.files.within("ws-b");
  expect(await files.save(WORKSPACE, "x.md", "text", "r1")).toEqual({ revision: "r2" });
  await files.create(CHECKOUT, "new.md", "file", "hello");
  await files.create(CHANGE, "dir", "folder");
  await files.move(CHECKOUT, "a.md", "b.md", { git: true });
  await files.move(CHANGE, "a.md", "b.md");
  await files.copy(BUILTIN, "a.md", "b.md");
  await files.move(CHANGE, "a.md", "b.md", { toRoot: CHECKOUT });
  await files.copy(CHECKOUT, "a.md", "b.md", { toRoot: CHANGE });
  expect(sent).toEqual([
    {
      method: "PUT",
      path: "/files/save?workspace=ws-a",
      body: { root: WORKSPACE, file: "x.md", text: "text", baseRevision: "r1" },
    },
    {
      method: "POST",
      path: "/files/create?workspace=ws-b",
      body: { root: CHECKOUT, file: "new.md", kind: "file", content: "hello" },
    },
    {
      method: "POST",
      path: "/files/create?workspace=ws-b",
      body: { root: CHANGE, file: "dir", kind: "folder" },
    },
    {
      method: "POST",
      path: "/files/move?workspace=ws-b",
      body: { root: CHECKOUT, from: "a.md", to: "b.md", git: true },
    },
    { method: "POST", path: "/files/move?workspace=ws-b", body: { root: CHANGE, from: "a.md", to: "b.md" } },
    { method: "POST", path: "/files/copy?workspace=ws-b", body: { root: BUILTIN, from: "a.md", to: "b.md" } },
    {
      method: "POST",
      path: "/files/move?workspace=ws-b",
      body: { root: CHANGE, from: "a.md", to: "b.md", toRoot: CHECKOUT },
    },
    {
      method: "POST",
      path: "/files/copy?workspace=ws-b",
      body: { root: CHECKOUT, from: "a.md", to: "b.md", toRoot: CHANGE },
    },
  ]);
});

test("without a context, or an empty one, the server's default runs every call", async () => {
  for (const within of [undefined, ""]) {
    const { client, sent } = scripted();
    const files = client.files.within(within);
    await files.list(CHANGE, "");
    await files.save(CHANGE, "a.md", "x");
    expect((await files.assess(CHANGE, "a.md")).revision).toBe("d1");
    await files.remove(CHANGE, "a.md", "d1");
    expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /files/list?root=change&change=c1&dir=",
      "PUT /files/save",
      "GET /files/deletion?root=change&change=c1&file=a.md",
      "DELETE /files?root=change&change=c1&file=a.md&revision=d1",
    ]);
  }
});

test("a read can be called off: its signal reaches the request", async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  const client = makeCorviClient({
    baseUrl: "http://x",
    fetch: async (input, init) => {
      signals.push(init?.signal);
      const path = new URL(String(input)).pathname;
      return Response.json(path.endsWith("/all") ? { files: [], truncated: false } : { entries: [] });
    },
  });
  const stop = new AbortController();
  const files = client.files.within();
  await files.list(CHANGE, "", { signal: stop.signal });
  await files.all(CHANGE, { signal: stop.signal });
  expect(signals).toEqual([stop.signal, stop.signal]);
});
