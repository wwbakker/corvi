/** `bun run test:clean` decides by a command line and a path alone, and a wrong answer ends somebody's terminals. */
import { expect, test } from "bun:test";
import { mayRemove, runOf, runOfEntry } from "../../../scripts/clean-test.ts";

test("a server and a terminal host are of the run that their command line names", () => {
  expect(runOf("/repo/apps/server/out/corvi --corvi-test-run=1a2b.3c4d serve")).toBe("1a2b.3c4d");
  expect(runOf("/tmp/corvi-1a2b.3c4d-server-AbC/corvi-server serve")).toBe("1a2b.3c4d");
  const host = "/my repos/corvi/packages/terminal-host/out/0123456789ab/corvi-terminal-host";
  expect(runOf(`${host} --socket /tmp/corvi-mabc.1x-hub-AbC123/state/corvi/host.sock`)).toBe("mabc.1x");
  // On macOS a folder's path can have two slashes in it.
  expect(runOf(`${host} --socket /var/folders/tp/T//corvi-mabc.1x-hub/state/corvi/host.sock`)).toBe(
    "mabc.1x",
  );
});

test("what is used for real, or only names one, is of no run", () => {
  for (const command of [
    "/home/me/.local/share/corvi/app/corvi serve",
    "/repo/apps/server/out/corvi serve",
    "/repo/packages/terminal-host/out/0123/corvi-terminal-host --socket /home/me/.local/state/corvi/host.sock",
    "/repo/packages/terminal-host/out/0123/corvi-terminal-host --socket /tmp/sandbox-x1/state/corvi/host.sock",
    "vim /tmp/corvi-1a2b.3c4d-server-AbC/config.json",
    "/tmp/corvi-1a2b.3c4d-server-AbC/bin/bash",
    "ls /tmp/corvi-1a2b.3c4d-x/corvi-terminal-host",
  ])
    expect([command, runOf(command)]).toEqual([command, undefined]);
});

test("a name is only read whole", () => {
  expect(runOf("/x/corvi --corvi-test-run=abc.defG serve")).toBeUndefined();
  expect(runOfEntry("corvi-term-abc")).toBeUndefined();
  expect(runOfEntry("corvi-abc.def-term-x")).toBe("abc.def");
  expect(runOfEntry("corvi-abc.def.pid")).toBe("abc.def");
  expect(runOfEntry("corvi-term-abc.pid")).toBeUndefined();
});

test("files go only when their run is named, or all are", () => {
  const own = { all: false, run: "1a2b.3c4d" };
  expect(mayRemove(own, "1a2b.3c4d")).toBe(true);
  expect(mayRemove(own, "9999.9999")).toBe(false);
  expect(mayRemove(own, undefined)).toBe(false);
  const nobody = { all: false, run: undefined };
  expect(mayRemove(nobody, "1a2b.3c4d")).toBe(false);
  expect(mayRemove(nobody, undefined)).toBe(false);
  expect(mayRemove({ all: true, run: undefined }, undefined)).toBe(true);
});
