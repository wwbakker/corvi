import { expect, test } from "bun:test";
import { existsSync } from "node:fs";

import { BLOOD_VERSION } from "@corvi/blood/node/blood";
import { idOf, inputsOf, PARTS } from "../src/inputs.ts";
import { phonesOf, refusalOf } from "../src/phones.ts";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test("the id is of what ends up in the app, in whatever order git names it", () => {
  const app = [
    ...["android/app/view.blood", "android/core/model.blood", "android/src/build.ts"],
    ...[
      "api/phone/package.blood",
      "api/phone/src/changes.blood",
      "package.lock",
      "window/icons/src/icons.blood",
      "window/theme/src/sky.blood",
    ],
    "workspace.blood",
  ];
  const beside = [
    ...["android/AGENTS.md", "android/core/model_tests.blood", "android/package.json", "android/.gitignore"],
    ...["android/test/build.test.ts", "api/phone/src/phone_tests.blood"],
  ];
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

test("the parts of the API and the window that the app uses are part of it, and the rest is not", () => {
  // Else each change of those would offer phones an update that has nothing new.
  expect(PARTS).toEqual([
    "android",
    "api/phone",
    "glass",
    "window/icons",
    "window/theme",
    "workspace.blood",
    "package.lock",
  ]);
  const files = PARTS.map((part) => new URL(`../../${part}`, import.meta.url));
  expect(files.filter((file) => !existsSync(file))).toEqual([]);
});

test("the app's Blood code names the version it is built with", async () => {
  const workspace = await Bun.file(new URL("../../workspace.blood", import.meta.url)).text();
  expect(workspace).toContain(`toolchain: "${BLOOD_VERSION}"\n`);
});
