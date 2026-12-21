import { test, expect } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DirectoryField } from "../src/settings/client/SettingsFields.tsx";
import { Effect } from "effect";
import type { CorviClient, DirectoryListingSpec } from "@corvi/client";
import { absolutePathOf, browserPathOf, diskProvider } from "../src/workspace/client/diskProvider.ts";
import { listingQuery } from "../src/workspace/client/repoListing.ts";
import type { Listing } from "../src/app-root/api.ts";

/**
 * The directory control, and the disk the pickers walk as a root of the file browser. The field is
 * rendered to static markup; the disk provider is driven over a scripted client: which listing it
 * asks for, what it makes of the answer, and that it changes nothing. The browser itself is the
 * page test's (`directoryPicker.page.test.ts`).
 */
const listing: Listing = {
  path: "/Users/me/Repos",
  entries: [
    { path: "/Users/me/Repos/acme", name: "acme", isRepo: true },
    { path: "/Users/me/Repos/beta", name: "beta", isRepo: false },
  ],
};

/** A client whose listing answers `listing` and records what it was asked. */
const scripted = (asked: DirectoryListingSpec[]): CorviClient =>
  ({
    repositories: {
      directories: (spec: DirectoryListingSpec) => {
        asked.push(spec);
        return Promise.resolve(listing);
      },
    },
  }) as unknown as CorviClient;

test("the directory field keeps the input, and adds a way to browse", () => {
  const html = renderToStaticMarkup(
    createElement(DirectoryField, {
      label: "Repositories directory",
      hint: "where it opens",
      value: "~/Repos",
      onChange: () => {},
    }),
  );
  expect(html).toContain("Repositories directory");
  // Typing stays possible: the field is the setting, the picker is an aid to it.
  expect(html).toContain('value="~/Repos"');
  expect(html).toContain("where it opens");
  expect(html).toContain("Browse…");
});

test("a locked directory field cannot be typed in or browsed", () => {
  const html = renderToStaticMarkup(
    createElement(DirectoryField, {
      label: "Repositories directory",
      value: "/tmp/repos",
      locked: "CORVI_REPOSITORIES_DIRECTORY",
      onChange: () => {},
    }),
  );
  expect(html).toContain("set by CORVI_REPOSITORIES_DIRECTORY");
  // Input and button both: the variable wins, so the page does not pretend otherwise.
  expect(html).toMatch(/<input[^>]*disabled/);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Browse…/);
});

test("an absolute directory is a path below the disk's root, and back", () => {
  expect(browserPathOf("/Users/me/Repos")).toBe("Users/me/Repos");
  expect(browserPathOf("/Users/me/Repos/")).toBe("Users/me/Repos");
  expect(browserPathOf("/")).toBe("");
  expect(absolutePathOf("Users/me/Repos")).toBe("/Users/me/Repos");
  expect(absolutePathOf("")).toBe("/");
});

test("the disk lists a directory's directories, and knows which are repositories", async () => {
  const asked: DirectoryListingSpec[] = [];
  const disk = diskProvider({ hidden: false, workspace: "client", client: scripted(asked) });
  const entries = await Effect.runPromise(disk.list("Users/me/Repos"));
  expect(entries).toEqual([
    { name: "acme", path: "Users/me/Repos/acme", kind: "directory" },
    { name: "beta", path: "Users/me/Repos/beta", kind: "directory" },
  ]);
  expect(asked).toEqual([{ path: "/Users/me/Repos", hidden: false, workspace: "client" }]);
  expect(disk.isRepository("Users/me/Repos/acme")).toBe(true);
  expect(disk.isRepository("Users/me/Repos/beta")).toBe(false);
});

test("hidden directories are asked for only by a provider made to show them", async () => {
  const asked: DirectoryListingSpec[] = [];
  await Effect.runPromise(diskProvider({ hidden: true, client: scripted(asked) }).list(""));
  expect(asked).toEqual([{ path: "/", hidden: true }]);
});

test("the disk changes nothing and reads no file", async () => {
  const disk = diskProvider({ hidden: false, client: scripted([]) });
  const refusals = await Promise.all(
    [
      disk.read("etc/passwd"),
      disk.write("a", "b"),
      disk.create("a", "directory"),
      disk.move("a", "b"),
      disk.copy("a", "b"),
      disk.delete("a"),
    ].map((effect) => Effect.runPromise(Effect.flip(effect))),
  );
  expect(refusals.map((error) => error._tag)).toEqual(Array(6).fill("ReadOnlyError"));
});

test("the listing query is the one request both callers make", () => {
  // Nothing asked for: the server's own start directory, hidden withheld.
  expect(listingQuery({})).toBe("");
  expect(listingQuery({ workspace: "client" })).toBe("workspace=client");
  expect(listingQuery({ hidden: true })).toBe("hidden=1");
  // An explicit path wins over the context, and is encoded like any other query value.
  expect(listingQuery({ path: "/a b" })).toBe("path=%2Fa+b");
  expect(listingQuery({ path: "/a", workspace: "client", hidden: true })).toBe("path=%2Fa&hidden=1");
  // An empty path is not a path: the context (or the global start) answers instead.
  expect(listingQuery({ path: "", workspace: "client" })).toBe("workspace=client");
});
