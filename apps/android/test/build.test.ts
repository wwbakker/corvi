import { expect, test } from "bun:test";
import { join } from "node:path";

import { idOf, inputsOf, pinnedBlood } from "../src/inputs.ts";
import { phonesOf, refusalOf } from "../src/phones.ts";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test("the id is of what ends up in the app, in whatever order git names it", () => {
  const app = ["app/view.blood", "core/model.blood", "package.lock", "src/build.ts"];
  const beside = ["AGENTS.md", "core/model_tests.blood", "package.json", "test/build.test.ts", ".gitignore"];
  expect(inputsOf([...beside, ...app.toReversed(), "package.lock"])).toEqual(app);
});

test("the id changes with a file's contents or name, and with the kind of build", () => {
  const file = { path: "a.blood", contents: bytes("one") };
  const ids = [
    idOf([file], false),
    idOf([file], true),
    idOf([{ ...file, contents: bytes("two") }], false),
    idOf([{ ...file, path: "b.blood" }], false),
    idOf([file, { ...file, path: "b.blood" }], false),
  ];
  expect(new Set(ids).size).toBe(ids.length);
  expect(idOf([{ ...file }], false)).toBe(ids[0]!);
});

test("connected phones are read from what adb lists", () => {
  const listed = `List of devices attached
A1B2                   device usb:1-1 product:tokay model:Pixel_9 device:tokay transport_id:1
emulator-5554          device
C3                     unauthorized usb:1-2 transport_id:3
D4                     offline usb:1-3 transport_id:4

`;
  expect(phonesOf(listed)).toEqual([
    { serial: "A1B2", name: "Pixel 9", allowed: true },
    { serial: "emulator-5554", name: "emulator-5554", allowed: true },
    { serial: "C3", name: "C3", allowed: false },
  ]);
});

test("a refused install says why, without the command", () => {
  const refused = (reason: string): string =>
    `adb install -r corvi.apk failed (1):\nadb: failed to install corvi.apk: Failure [${reason}]\n`;
  expect(refusalOf(refused("INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match"))).toContain(
    "Uninstall it there",
  );
  expect(refusalOf(refused("INSTALL_FAILED_USER_RESTRICTED: Install canceled by user"))).toBe(
    "the phone refused it (INSTALL_FAILED_USER_RESTRICTED)",
  );
  expect(refusalOf("adb: device 'A1B2' not found")).toBeUndefined();
});

test("the build uses the Blood its workspace names, which CI installs too", async () => {
  const android = join(import.meta.dir, "..");
  const pinned = pinnedBlood(await Bun.file(join(android, "workspace.blood")).text());
  expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
  expect(await Bun.file(join(android, "../../.github/workflows/ci.yml")).text()).toContain(
    `BLOOD_VERSION: ${pinned}\n`,
  );
  expect(() => pinnedBlood("Workspace {}")).toThrow("names no toolchain");
});
