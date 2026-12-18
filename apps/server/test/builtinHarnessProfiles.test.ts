/** The built-in harness profiles every registered harness ships with its implementation: valid
 * files, one under each harness's own id that runs it, and chains that end at them. */
import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";

import { mergeHarnessProfileFiles, resolveHarnessProfile } from "@corvi/agents/harness-profile-discovery";
import { parseHarnessProfileFile } from "@corvi/agents/harness-profile";
import { HARNESSES } from "../src/harnesses/registry.ts";

/** Every built-in harness profile, as discovery reads the built-in source. */
const builtins = HARNESSES.all.flatMap((harness) =>
  readdirSync(harness.builtinProfiles)
    .filter((name) => name.endsWith(".harness.md"))
    .sort()
    .map((name) => ({
      harness: harness.id,
      id: name.slice(0, -".harness.md".length),
      text: readFileSync(join(harness.builtinProfiles, name), "utf8"),
    })),
);

test("every harness ships a valid built-in profile under its own id, which runs it", () => {
  for (const file of builtins) expect(Result.isSuccess(parseHarnessProfileFile(file.text))).toBe(true);
  const discovery = mergeHarnessProfileFiles(
    builtins.map(({ id, text }) => ({ id, source: "builtin" as const, text })),
    HARNESSES.catalog,
  );
  expect(discovery.skipped).toEqual([]);
  for (const harness of HARNESSES.all) {
    const own = resolveHarnessProfile(discovery, harness.id);
    expect(Result.isSuccess(own) && own.success.harness).toBe(harness.id);
    // A built-in sets nothing its harness would warn about.
    expect(Result.isSuccess(own) && own.success.warnings).toEqual([]);
  }
  // Every other built-in resolves, to the harness whose directory ships it.
  for (const file of builtins) {
    const resolved = resolveHarnessProfile(discovery, file.id);
    expect(Result.isSuccess(resolved) && resolved.success.harness).toBe(file.harness);
  }
});

test("built-in ids are unique across the harnesses", () => {
  const ids = builtins.map((file) => file.id);
  expect(new Set(ids).size).toBe(ids.length);
});
