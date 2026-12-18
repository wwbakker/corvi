/** The registry: a harness is one implementation added to it, and everything Corvi asks of
 * harnesses (discovery's support, the default, global extensions) comes from it. */
import { expect, test } from "bun:test";
import { Result } from "effect";

import { mergeHarnessProfileFiles, resolveHarnessProfileByKey } from "../src/harnessProfileDiscovery.ts";
import { harnessRegistry } from "../src/harnesses/index.ts";
import { echo } from "./support/echoHarness.ts";

const echoBuiltin = {
  id: "echo",
  source: "builtin" as const,
  text: "---\nlabel: Echo\nharness: echo\n---\n",
};

test("the first harness is the default, and every id is registered once", () => {
  const other = { ...echo, id: "other", program: "other-harness" };
  const registry = harnessRegistry([other, echo]);
  expect(registry.default.id).toBe("other");
  expect(registry.catalog.defaultBase).toBe("other");
  expect(registry.get("echo")).toBe(echo);
  expect(registry.get("nope")).toBeUndefined();
  expect(() => harnessRegistry([echo, echo])).toThrow('harness "echo" is registered twice');
  expect(() => harnessRegistry([])).toThrow("at least one harness");
});

test("a harness added to the registry is one discovery resolves, warning about what it ignores", () => {
  const registry = harnessRegistry([echo]);
  const discovery = mergeHarnessProfileFiles(
    [
      echoBuiltin,
      {
        id: "loud",
        source: "workspace",
        text: "---\nlabel: Loud\nmodel: m1\neffort: shout\nskills:\n  mode: none\n---\n",
      },
    ],
    registry.catalog,
  );
  // A file without a base is based on the default harness's built-in: echo's here.
  const resolved = resolveHarnessProfileByKey(discovery, "workspace:loud");
  expect(Result.isSuccess(resolved)).toBe(true);
  if (Result.isFailure(resolved)) return;
  expect(resolved.success.harness).toBe("echo");
  expect(resolved.success.fields.model).toBe("m1");
  const warnings = resolved.success.warnings.map((warning) => warning.message).join("; ");
  expect(warnings).toContain("shout");
  expect(warnings).toContain("skills");
  // Its implementation makes what a pane runs, with nothing else told about it.
  expect(
    echo.windowCommand({
      directory: "/w",
      prompt: "it's",
      tools: { questions: "corvi", ownSubagents: true },
    }),
  ).toBe("exec echo-harness 'it'\\''s'");
  expect(echo.profileVariables(resolved.success.fields, {}, { corviSkills: [] })).toEqual({
    ECHO_HARNESS_MODEL: "m1",
  });
});

test("a harness the registry does not have is an unknown harness, not a parse failure", () => {
  const discovery = mergeHarnessProfileFiles(
    [
      echoBuiltin,
      {
        id: "other",
        source: "workspace",
        text: "---\nlabel: Other\nbasedOnHarnessProfile: echo\nharness: gone\n---\n",
      },
    ],
    harnessRegistry([echo]).catalog,
  );
  const resolved = resolveHarnessProfileByKey(discovery, "workspace:other");
  expect(Result.isFailure(resolved) && resolved.failure.kind).toBe("unknown-harness");
});

test("only the harnesses that link an extension globally have one", () => {
  expect(harnessRegistry([echo]).globalExtensions).toEqual([]);
  const extension = {
    name: "echo",
    label: "echo plugin",
    installedName: "corvi",
    target: "directory" as const,
    requiredFiles: [],
    dirVariable: "ECHO_PLUGIN_DIR",
    defaultDir: (home: string): string => `${home}/.echo`,
  };
  expect(
    harnessRegistry([echo, { ...echo, id: "linked", globalExtension: extension }]).globalExtensions,
  ).toEqual([extension]);
});

test("a harness that takes skills acts on the skills section, and one that cannot hide its own warns", () => {
  const discoveryWith = (harness: typeof echo, mode: string): ReturnType<typeof mergeHarnessProfileFiles> =>
    mergeHarnessProfileFiles(
      [echoBuiltin, { id: "p", source: "workspace", text: `---\nlabel: P\nskills:\n  mode: ${mode}\n---\n` }],
      harnessRegistry([harness]).catalog,
    );
  const warningsOf = (harness: typeof echo, mode: string): readonly string[] => {
    const resolved = resolveHarnessProfileByKey(discoveryWith(harness, mode), "workspace:p");
    return Result.isSuccess(resolved)
      ? resolved.success.warnings.map((warning) => warning.message)
      : ["unresolved"];
  };
  const keeps = { ...echo, skills: { canHideOwn: false } };
  const hides = { ...echo, skills: { canHideOwn: true } };
  expect(warningsOf(keeps, "all")).toEqual([]);
  expect(warningsOf(keeps, "harness")).toEqual([]);
  expect(warningsOf(keeps, "corvi")).toEqual([
    'skills mode "corvi": echo-harness cannot hide its own skills, so they stay on',
  ]);
  expect(warningsOf(keeps, "none")).toEqual([
    'skills mode "none": echo-harness cannot hide its own skills, so they stay on',
  ]);
  expect(warningsOf(hides, "none")).toEqual([]);
  // A harness without skills support is told its skills section is not acted on.
  expect(warningsOf(echo, "corvi").join("; ")).toContain("skills are not supported");
});
