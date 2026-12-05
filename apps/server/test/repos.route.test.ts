import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DirectoryListingDto } from "@corvi/contracts/api";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

/**
 * The directory browser's route (`GET /api/repos`) over a running server: which directory a
 * listing opens on, what a context's own setting contributes, what `hidden=1` adds, and that a
 * relative path is a 400. The listing itself is pinned in `repos.browse.test.ts`; the picker that
 * drives the route is the UI's page test (`packages/ui-corvi/test/directoryPicker.page.test.ts`).
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
let globalDir: string;
let clientDir: string;
/** The configured start directory: a subdirectory of the global one, so the two differ. */
let startDir: string;

beforeAll(async () => {
  tmp = await testTempDir("repos-route");
  globalDir = join(tmp, "global-repos");
  startDir = join(globalDir, "alpha");
  clientDir = join(tmp, "client-repos");
  await mkdir(join(startDir, ".git"), { recursive: true });
  await mkdir(join(startDir, "inner"), { recursive: true });
  await mkdir(join(globalDir, ".secret"), { recursive: true });
  await mkdir(join(clientDir, "beta"), { recursive: true });

  // The configured start is a subdirectory of the global directory, so a test can tell "the
  // field's value" and "the global start" apart; the client workspace names its own.
  await writeFile(
    join(tmp, "config.json"),
    JSON.stringify({
      repositoriesDirectory: startDir,
      workspaces: [
        { id: "default", name: "Default" },
        { id: "client", name: "Client", settings: { repositoriesDirectory: clientDir } },
      ],
    }),
  );

  ({ server, url } = await startTestServer(tmp));
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

const listing = (query: string): Promise<DirectoryListingDto> =>
  fetch(`${url}/api/repos${query}`).then((r) => r.json() as Promise<DirectoryListingDto>);

test("the route opens on the configured start directory, hidden directories withheld", async () => {
  const at = await listing("");
  expect(at.path).toBe(startDir);
  expect(at.entries.map((e) => e.name)).toEqual(["inner"]);
  expect(at.entries[0]!.path).toBe(join(startDir, "inner"));
});

test("hidden=1 is what brings dot-directories back", async () => {
  expect((await listing("?hidden=1")).entries.map((e) => e.name)).toEqual([".git", "inner"]);
});

test("a context's own repositories directory wins over the global one", async () => {
  const own = await listing("?workspace=client");
  expect(own.path).toBe(clientDir);
  expect(own.entries.map((e) => e.name)).toEqual(["beta"]);
  // A context that names none inherits the global start.
  expect((await listing("?workspace=default")).path).toBe(startDir);
});

test("an explicit path is listed, and a relative one is refused", async () => {
  expect((await listing(`?path=${encodeURIComponent(globalDir)}`)).path).toBe(globalDir);

  const bad = await fetch(`${url}/api/repos?path=relative`);
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toContain("not an absolute path");
});
