import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { testTempDir } from "@corvi/test-support/temp";
import { askedOf } from "../src/asked.ts";

test("the commands that people and an installed Corvi give are read", () => {
  expect(askedOf(["install"])).toEqual({ to: "install" });
  expect(askedOf(["uninstall"])).toEqual({ to: "uninstall" });
  expect(askedOf(["install", "--in-place", "/Applications/Corvi.app"])).toEqual({
    to: "install",
    inPlace: "/Applications/Corvi.app",
  });
});

test("who asks for help gets that, and installs or removes nothing", () => {
  for (const flag of ["--help", "-h"])
    for (const before of [[], ["install"], ["uninstall"], ["install", "--in-place"]])
      expect(askedOf([...before, flag])).toEqual({ to: "help" });
});

test("anything else is refused, and named", () => {
  const why = (...args: readonly string[]): string => {
    const asked = askedOf(args);
    return asked.to === "refuse" ? asked.why : `it would ${asked.to}`;
  };
  expect(why()).toBe("say whether to install or uninstall");
  expect(why("remove")).toBe("unknown command remove");
  expect(why("install", "--nope")).toBe("install does not take --nope");
  expect(why("uninstall", "--nope")).toBe("uninstall does not take --nope");
  expect(why("uninstall", "--in-place", "/a.app")).toBe("uninstall does not take --in-place");
  expect(why("install", "--in-place", "/a.app", "more")).toBe("install does not take more");
  for (const missing of [[], [""], ["--nope"]])
    expect(why("install", "--in-place", ...missing)).toBe("--in-place needs the bundle to replace");
});

test("the installer itself removes nothing for who asks for help, or for something it does not know", async () => {
  const home = await testTempDir("installer");
  // What `uninstall` removes: the launcher on Linux, the bundle on macOS.
  const installed = [
    join(home, ".local/bin/corvi"),
    join(home, "Applications/Corvi.app/Contents/Info.plist"),
  ];
  try {
    for (const file of installed) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, "");
    }
    const run = (...args: readonly string[]): ReturnType<typeof spawnSync> =>
      spawnSync(process.execPath, [fileURLToPath(new URL("../src/install.ts", import.meta.url)), ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: home,
          XDG_DATA_HOME: join(home, "data"),
          XDG_STATE_HOME: join(home, "state"),
        },
      });
    const help = run("uninstall", "--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toStartWith("usage: ");
    const refused = run("uninstall", "--nope");
    expect(refused.status).toBe(2);
    expect(refused.stderr).toStartWith("uninstall does not take --nope\nusage: ");
    expect(installed.filter((file) => !existsSync(file))).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("uninstalling removes what installs built, and not the compiler beside it", async () => {
  const home = await testTempDir("installer");
  const [built, compiler] = ["install/objs", "blood"].map((name) => join(home, ".cache/corvi", name));
  try {
    for (const folder of [built, compiler]) await mkdir(String(folder), { recursive: true });
    const { status, stdout } = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../src/install.ts", import.meta.url)), "uninstall"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: home,
          XDG_DATA_HOME: join(home, "data"),
          XDG_STATE_HOME: join(home, "state"),
        },
      },
    );
    expect(status).toBe(0);
    expect(stdout).toContain(`removed: ${join(home, ".cache/corvi/install")}\n`);
    expect([existsSync(dirname(String(built))), existsSync(String(compiler))]).toEqual([false, true]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
