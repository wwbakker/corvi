import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { ConfigIndex, ConfigMoved, ConfigReferences } from "@corvi/contracts/config-files";
import { gatewayRoutes } from "../src/gateway/routes.ts";
import {
  rootQuery,
  type DeletionAssessment,
  type FileContent,
  type FileRootRef,
  type TreeListing,
} from "@corvi/contracts/files";
import { routeFetchOf, startTestServer, stopTestServer, testTempDir, writeTestConfig } from "./helpers.ts";

/**
 * The file API of a remote workspace, reached the way the page reaches it: through this server's
 * gateway (`/remote/<source>/api/files/…`) to the remote's own server, a real one, which holds the
 * change and its files. A change folder's file is listed, read, saved, copied and deleted there.
 */
let tmp: string;
let remoteUrl: string;
let remote: ReturnType<typeof Bun.spawn>;

const SOURCE = "far";
const CHANGE = "REMOTE-files";
const ROOT: FileRootRef = { _tag: "change", change: CHANGE };
const gateway = routeFetchOf(gatewayRoutes);

const viaGateway = (path: string, init: RequestInit = {}): Promise<Response> =>
  gateway(`/remote/${SOURCE}/api/files${path}`, init);
const get = (route: string, query = "", method = "GET"): Promise<Response> =>
  viaGateway(`${route ? `/${route}` : ""}?${rootQuery(ROOT).toString()}${query ? `&${query}` : ""}`, {
    method,
  });
const send = (route: string, method: string, body: object): Promise<Response> =>
  viaGateway(`/${route}`, {
    method,
    body: JSON.stringify({ root: ROOT, ...body }),
    headers: { "content-type": "application/json" },
  });

beforeAll(async () => {
  tmp = await testTempDir("file-api-remote");
  ({ server: remote, url: remoteUrl } = await startTestServer(tmp));
  const created = await fetch(`${remoteUrl}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: CHANGE, title: "Remote files", state: "Ideation" }),
  });
  expect(created.status).toBe(201);
  writeTestConfig({
    workspaces: [{ id: SOURCE, name: "Far", remote: { url: remoteUrl, workspace: "default" } }],
  });
}, 60_000);

afterAll(async () => {
  await stopTestServer(remote, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("a remote change's files are listed, read, saved, copied and deleted through the gateway", async () => {
  expect((await send("create", "POST", { file: "notes/todo.md", content: "- one\n" })).status).toBe(200);
  const listing = (await (await get("list", "dir=notes")).json()) as TreeListing;
  expect(listing.entries).toEqual([{ name: "todo.md", path: "notes/todo.md", kind: "file" }]);

  const read = (await (await get("read", "file=notes/todo.md")).json()) as FileContent;
  if (read._tag !== "Text") throw new Error(`expected text, got ${read._tag}`);
  expect(read.text).toBe("- one\n");
  const saved = await send("save", "PUT", {
    file: "notes/todo.md",
    text: "- two\n",
    baseRevision: read.revision,
  });
  expect(saved.status).toBe(200);
  // The stale revision is refused there as here.
  expect(
    (await send("save", "PUT", { file: "notes/todo.md", text: "x", baseRevision: read.revision })).status,
  ).toBe(409);

  expect((await send("copy", "POST", { from: "notes/todo.md", to: "notes/done.md" })).status).toBe(200);
  const copied = (await (await get("read", "file=notes/done.md")).json()) as FileContent;
  expect(copied).toMatchObject({ _tag: "Text", text: "- two\n" });

  const assessment = (await (await get("deletion", "file=notes")).json()) as DeletionAssessment;
  expect(assessment.files).toBe(2);
  expect((await get("", `file=notes&revision=${assessment.revision}`, "DELETE")).status).toBe(200);
  expect((await get("read", "file=notes/todo.md")).status).toBe(404);
});

test("a remote workspace's configuration files are made and indexed through the gateway", async () => {
  const workspace: FileRootRef = { _tag: "workspace", workspace: "default" };
  const made = await gateway(`/remote/${SOURCE}/api/files/create`, {
    method: "POST",
    body: JSON.stringify({
      root: workspace,
      file: "team/helper.subagent.md",
      content: "---\nlabel: Helper\nharness: pi\n---\nHelp.\n",
    }),
    headers: { "content-type": "application/json" },
  });
  expect(made.status).toBe(200);
  const index = (await (
    await gateway(`/remote/${SOURCE}/api/config/index?${rootQuery(workspace).toString()}`)
  ).json()) as ConfigIndex;
  expect(index.files.find((file) => file.path === "team/helper.subagent.md")).toMatchObject({
    type: "subagent",
    key: "workspace:team/helper",
    label: "Helper",
  });

  // What a move would rewrite, and the move, are the remote's too.
  const query = `${rootQuery(workspace).toString()}&from=team/helper.subagent.md&to=crew/helper.subagent.md`;
  const references = await gateway(`/remote/${SOURCE}/api/config/references?${query}`);
  expect(references.status).toBe(200);
  expect(((await references.json()) as ConfigReferences).references).toEqual([]);
  const moved = await gateway(`/remote/${SOURCE}/api/config/move`, {
    method: "POST",
    body: JSON.stringify({
      root: workspace,
      from: "team/helper.subagent.md",
      to: "crew/helper.subagent.md",
      rewrite: true,
    }),
    headers: { "content-type": "application/json" },
  });
  expect(moved.status).toBe(200);
  expect(((await moved.json()) as ConfigMoved).file).toBe("crew/helper.subagent.md");
});
