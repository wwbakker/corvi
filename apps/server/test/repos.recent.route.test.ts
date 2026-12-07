import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeCorviClient } from "@corvi/client";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

/**
 * The recent strip's route (`GET /api/repos/recent`) over a running server: it reads the change
 * records the server holds, active and archived, answers for the context `?workspace=` names, and
 * the client decodes what it sends. Ordering, de-duplication and the limit are pinned in
 * `repos.recent.test.ts`; the strip itself is the UI's page test (`repoBrowser.page.test.ts`).
 */
let tmp: string;
let server: ReturnType<typeof Bun.spawn>;
let url: string;

const repo = (name: string): string => join(tmp, "repos", name);

/** A change record as the store writes it, placed under `root` before the server starts. */
const seed = async (
  root: string,
  id: string,
  createdAt: string,
  paths: string[],
  workspace?: string,
): Promise<void> => {
  await mkdir(join(tmp, root, id), { recursive: true });
  await writeFile(
    join(tmp, root, id, "change.json"),
    JSON.stringify({
      id,
      branch: id,
      state: root === "changes" ? "Implementation" : "Completed",
      createdAt,
      ...(workspace === undefined ? {} : { workspace }),
      checkouts: paths.map((path) => ({ path, location: "new", branch: { kind: "change" } })),
    }),
  );
};

beforeAll(async () => {
  tmp = await testTempDir("repos-recent-route");
  for (const name of ["alpha", "beta", "gamma"]) await mkdir(join(repo(name), ".git"), { recursive: true });
  await writeFile(
    join(tmp, "config.json"),
    JSON.stringify({
      workspaces: [
        { id: "default", name: "Default" },
        { id: "client", name: "Client" },
      ],
    }),
  );
  await seed("changes", "OLDER", "2026-12-01T00:00:00.000Z", [repo("alpha")]);
  // A finished change still says which repositories were worked on.
  await seed("changes-archive", "NEWER", "2026-12-03T00:00:00.000Z", [repo("beta")], "default");
  await seed("changes", "CLIENT", "2026-12-02T00:00:00.000Z", [repo("gamma")], "client");

  ({ server, url } = await startTestServer(tmp));
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("the route answers the named context's repositories, most recently active change first", async () => {
  const client = makeCorviClient({ baseUrl: url });
  // No workspace is the default context, which also holds the change that names none.
  expect((await client.repositories.recent()).entries.map((e) => e.name)).toEqual(["beta", "alpha"]);
  expect(await client.repositories.recent("client")).toEqual({
    entries: [{ path: repo("gamma"), name: "gamma", isRepo: true }],
  });
});
