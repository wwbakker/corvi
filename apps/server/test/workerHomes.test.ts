import { expect, test } from "bun:test";

import { WorkerId } from "@corvi/contracts/runners";
import { inTurn } from "../src/workers/server/handover.ts";
import { onHomeWorker, withDirectory, type RemoteHome } from "../src/workers/server/homes.ts";

/** How a path of this machine is said to a worker that is the home of a change's checkouts. */

test("a directory is rewritten where it is named whole, never as the start of another name", () => {
  const rewrite = (text: string): string => withDirectory(text, "/changes/fix", "/w/fix");
  expect(rewrite("/changes/fix")).toBe("/w/fix");
  expect(rewrite("/changes/fix/app/src")).toBe("/w/fix/app/src");
  expect(rewrite("/bin:/changes/fix/bin:/usr/bin")).toBe("/bin:/w/fix/bin:/usr/bin");
  expect(rewrite('{"dir":"/changes/fix"}')).toBe('{"dir":"/w/fix"}');
  expect(rewrite("--git-dir=/changes/fix/.git")).toBe("--git-dir=/w/fix/.git");
  // Another change whose name starts the same is another directory.
  expect(rewrite("/changes/fix-2/app")).toBe("/changes/fix-2/app");
  expect(rewrite("/changes/fix.bak")).toBe("/changes/fix.bak");
  // The directory's own characters are not a pattern, and neither is what replaces it.
  expect(withDirectory("/a/b+c (1)/x", "/a/b+c (1)", "/w/$&")).toBe("/w/$&/x");
});

test("the change's directory is the worker's under either name it has here", () => {
  const home: RemoteHome = {
    worker: WorkerId.make("mac"),
    // A link in the way: the settings name one path, the disk another.
    serverDir: "/private/var/corvi/changes/PROJ-1",
    namedDir: "/var/corvi/changes/PROJ-1",
    remoteDir: "/Users/me/worker/changes/PROJ-1",
    clones: ["app"],
  };
  expect(onHomeWorker(home, "/var/corvi/changes/PROJ-1/app")).toBe("/Users/me/worker/changes/PROJ-1/app");
  expect(onHomeWorker(home, "/private/var/corvi/changes/PROJ-1/app")).toBe(
    "/Users/me/worker/changes/PROJ-1/app",
  );
  expect(onHomeWorker(home, "/var/corvi/changes/PROJ-10/app")).toBe("/var/corvi/changes/PROJ-10/app");
});

test("what is decided about one change's home is decided one at a time, in the order asked", async () => {
  const said: string[] = [];
  const slow = inTurn("PROJ-TURN", async () => {
    said.push("move starts");
    await new Promise((resolve) => setTimeout(resolve, 30));
    said.push("move ends");
  });
  const failing = inTurn("PROJ-TURN", async () => {
    said.push("give up");
    throw new Error("could not");
  });
  const after = inTurn("PROJ-TURN", async () => said.push("open"));
  // Another change does not wait for this one.
  await inTurn("PROJ-OTHER", async () => said.push("other"));
  expect(said).toEqual(["move starts", "other"]);
  await expect(failing).rejects.toThrow("could not");
  await Promise.all([slow, after]);
  // A turn that failed does not stop the one behind it.
  expect(said).toEqual(["move starts", "other", "move ends", "give up", "open"]);
});
