/** Which harnesses this machine offers: installed (its program on the PATH a pane gets) and not
 * turned off in Settings › Harnesses (`src/harnesses/server/availability.ts`). */
import { expect, test } from "bun:test";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Result } from "effect";

import { harnessRegistry } from "@corvi/agents/harnesses";
import { mergeHarnessProfileFiles, resolveHarnessProfile } from "@corvi/agents/harness-profile-discovery";
import { HARNESSES } from "../src/harnesses/registry.ts";
import { echo } from "./support/echoHarness.ts";
import { HARNESS_PROGRAMS, withHarnessStandIns } from "@corvi/test-support/server";
import { testTempDir } from "@corvi/test-support/temp";
import {
  availabilityOf,
  defaultHarness,
  harnessCatalog,
  refuseDisabled,
  unavailableReason,
  withAvailability,
} from "../src/harnesses/server/availability.ts";

const withBin = async (body: (bin: string) => Promise<void>): Promise<void> => {
  const root = await testTempDir("harness-availability");
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  try {
    await body(bin);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const install = async (bin: string, program: string): Promise<void> => {
  await writeFile(join(bin, program), "#!/bin/sh\n");
  await chmod(join(bin, program), 0o755);
};

test("a harness is installed when its program is on the pane's PATH, and offered unless it is off", () =>
  withBin(async (bin) => {
    const [installed, missing] = HARNESSES.all;
    if (installed === undefined || missing === undefined) throw new Error("two harnesses expected");
    await install(bin, installed.program);
    const inputs = { harnesses: HARNESSES, path: bin, disabled: [] };
    expect(availabilityOf(installed, inputs)).toEqual({
      installed: true,
      programPath: join(bin, installed.program),
      enabled: true,
    });
    const absent = availabilityOf(missing, inputs);
    expect(absent.installed).toBe(false);
    expect(absent.unavailable).toContain(`\`${missing.program}\` is not on the PATH`);
    // Turned off wins, installed or not.
    const off = availabilityOf(installed, { harnesses: HARNESSES, path: bin, disabled: [installed.id] });
    expect(off).toMatchObject({ installed: true, enabled: false });
    expect(off.unavailable).toContain("turned off in Settings › Harnesses");
    // An unset PATH finds nothing.
    expect(availabilityOf(installed, { harnesses: HARNESSES, path: undefined, disabled: [] }).installed).toBe(
      false,
    );
  }));

test("the catalog lists every registered harness with its availability, the default marked", () =>
  withBin(async (bin) => {
    await install(bin, HARNESSES.default.program);
    const catalog = harnessCatalog({ harnesses: HARNESSES, path: bin, disabled: [] });
    expect(catalog.harnesses.map((one) => one.id)).toEqual(HARNESSES.all.map((one) => one.id));
    expect(catalog.harnesses.filter((one) => one.default).map((one) => one.id)).toEqual([
      HARNESSES.default.id,
    ]);
    const first = catalog.harnesses[0];
    expect(first).toMatchObject({
      builtinProfile: `builtin:${HARNESSES.default.id}`,
      installed: true,
      enabled: true,
    });
    expect(first?.unavailable).toBeUndefined();
    expect(catalog.harnesses.slice(1).every((one) => one.unavailable !== undefined)).toBe(true);
    // What each does with skills, as its implementation declares it.
    for (const harness of HARNESSES.all) {
      const listed = catalog.harnesses.find((one) => one.id === harness.id);
      expect(listed?.skills).toBe(
        harness.skills === undefined ? "none" : harness.skills.canHideOwn ? "corvi" : "corvi-keeps-own",
      );
    }
    expect(catalog.harnesses.some((one) => one.skills === "none")).toBe(true);
  }));

test("a profile summary is marked with why its harness cannot run, and an unknown harness is not", () =>
  withBin(async (bin) => {
    const id = HARNESSES.default.id;
    await install(bin, HARNESSES.default.program);
    expect(
      withAvailability({ key: "k", harness: id }, { harnesses: HARNESSES, path: bin, disabled: [] }),
    ).toEqual({
      key: "k",
      harness: id,
    });
    expect(
      withAvailability({ key: "k", harness: id }, { harnesses: HARNESSES, path: bin, disabled: [id] })
        .unavailable,
    ).toContain("turned off");
    // No harness yet, or one Corvi does not have: discovery reports those on its own.
    const noHarness: { readonly key: string; readonly harness?: string } = { key: "k" };
    expect(withAvailability(noHarness, { harnesses: HARNESSES, path: bin, disabled: [] })).toEqual({
      key: "k",
    });
    expect(
      unavailableReason("no-such-harness", {
        harnesses: HARNESSES,
        path: bin,
        disabled: ["no-such-harness"],
      }),
    ).toBeUndefined();
  }));

test("a start of a harness that is turned off is refused, naming where it is turned on", async () => {
  const id = HARNESSES.default.id;
  const refused = await Effect.runPromise(
    Effect.result(refuseDisabled(id, { harnesses: HARNESSES, path: "", disabled: [id] })),
  );
  expect(Result.isFailure(refused) && refused.failure.message).toContain("Settings › Harnesses");
  const allowed = await Effect.runPromise(
    Effect.result(refuseDisabled(id, { harnesses: HARNESSES, path: "", disabled: [] })),
  );
  expect(Result.isSuccess(allowed)).toBe(true);
});

test("when the default harness cannot run here, the first that can is the default, with a note", () =>
  withBin(async (bin) => {
    const [preferred, second, third] = HARNESSES.all;
    if (preferred === undefined || second === undefined || third === undefined)
      throw new Error("three harnesses expected");
    await install(bin, preferred.program);
    await install(bin, third.program);
    // Installed and on: the default harness, no note.
    expect(defaultHarness({ harnesses: HARNESSES, path: bin, disabled: [] })).toEqual({ harness: preferred });
    // Turned off: the next that can run, in registry order (the second is not installed).
    const off = defaultHarness({ harnesses: HARNESSES, path: bin, disabled: [preferred.id] });
    expect(off.harness.id).toBe(third.id);
    expect(off.note).toBe(
      `${preferred.label} is turned off in Settings › Harnesses, so ${third.label} is the default`,
    );
    const catalog = harnessCatalog({ harnesses: HARNESSES, path: bin, disabled: [preferred.id] });
    expect(catalog.harnesses.filter((one) => one.default).map((one) => one.id)).toEqual([third.id]);
    expect(catalog.defaultNote).toBe(off.note);
    // Not installed: the same.
    expect(defaultHarness({ harnesses: HARNESSES, path: bin, disabled: [] }).harness.id).toBe(preferred.id);
    await rm(join(bin, preferred.program));
    expect(defaultHarness({ harnesses: HARNESSES, path: bin, disabled: [] }).note).toContain(
      "is not installed here",
    );
    // None can run: the default harness still, and its pane says what is missing.
    expect(defaultHarness({ harnesses: HARNESSES, path: bin, disabled: [third.id] })).toEqual({
      harness: preferred,
    });
  }));

test("a harness added to the registry is offered, can be the default, resolves and is refused when off", () =>
  withBin(async (bin) => {
    // The proof that adding a harness is adding its implementation to the registry: nothing else
    // in the server names one, so the test harness goes everywhere the registry does.
    const harnesses = harnessRegistry([...HARNESSES.all, echo]);
    await install(bin, echo.program);
    const off = HARNESSES.all.map((harness) => harness.id);
    const inputs = { harnesses, path: bin, disabled: off };
    const entry = harnessCatalog(inputs).harnesses.find((one) => one.id === "echo");
    expect(entry).toMatchObject({
      builtinProfile: "builtin:echo",
      installed: true,
      enabled: true,
      default: true,
      efforts: ["loud", "quiet"],
      resumes: true,
    });
    expect(defaultHarness(inputs)).toMatchObject({ harness: { id: "echo" } });
    const refused = await Effect.runPromise(
      Effect.result(refuseDisabled("echo", { ...inputs, disabled: ["echo"] })),
    );
    expect(Result.isFailure(refused) && refused.failure.message).toBe(
      "Echo is turned off in Settings › Harnesses",
    );

    // A profile on it resolves through discovery over the registry's catalog, with its efforts.
    const discovery = mergeHarnessProfileFiles(
      [
        { id: "echo", source: "builtin", text: "---\nlabel: Echo\nharness: echo\n---\n" },
        {
          id: "loud",
          source: "workspace",
          text: "---\nlabel: Loud\nbasedOnHarnessProfile: echo\neffort: loud\n---\n",
        },
      ],
      harnesses.catalog,
    );
    const resolved = resolveHarnessProfile(discovery, "loud");
    expect(Result.isSuccess(resolved) && resolved.success.harness).toBe("echo");
    expect(Result.isSuccess(resolved) && resolved.success.warnings).toEqual([]);
  }));

test("a test server's stand-ins are the registry's programs, and an installed program stays the real one", () =>
  withBin(async (bin) => {
    expect<readonly string[]>([...HARNESS_PROGRAMS].sort()).toEqual(
      HARNESSES.all.map((h) => h.program).sort(),
    );
    await install(bin, "pi");
    const tmp = join(bin, "..");
    const path = withHarnessStandIns(tmp, bin);
    const standIns = join(tmp, "harness-bin");
    // Placed last, so a program the machine has wins over its stand-in.
    expect(path).toBe(`${bin}:${standIns}`);
    expect((await readdir(standIns)).sort()).toEqual(HARNESS_PROGRAMS.filter((p) => p !== "pi").sort());
    const inputs = { harnesses: HARNESSES, path, disabled: [] };
    expect(HARNESSES.all.every((harness) => availabilityOf(harness, inputs).installed)).toBe(true);
    // Nothing to stand in for: the PATH is returned as it was.
    expect(withHarnessStandIns(tmp, path)).toBe(path);
  }));
