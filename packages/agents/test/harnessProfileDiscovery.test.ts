import { expect, test } from "bun:test";
import { Result } from "effect";

import { parseHarnessProfileFields, type HarnessProfileFields } from "../src/harnessProfileFields.ts";
import {
  describeHarnessProfileError,
  mergeHarnessProfileFiles,
  resolveHarnessProfile,
  resolveHarnessProfileByKey,
  type HarnessProfileDiscovery,
  type HarnessProfileFileInput,
  type HarnessProfileResolutionError,
  type ResolvedHarnessProfile,
} from "../src/harnessProfileDiscovery.ts";
import { TEST_CATALOG } from "./support/catalog.ts";

const fileOf = (
  id: string,
  source: HarnessProfileFileInput["source"],
  fields: Record<string, unknown>,
  origin?: string,
): HarnessProfileFileInput => ({
  id,
  source,
  origin,
  originLabel: origin,
  text: `---\n${JSON.stringify(fields)}\n---\n${id} notes`,
});

/** The overlay a referencing file contributes: its frontmatter fields, defaulted to empty
 * sections the way a harness profile file without a section is. */
const overlayOf = (source: Record<string, unknown>): HarnessProfileFields => {
  const parsed = parseHarnessProfileFields(source);
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  const { basedOnHarnessProfile: _base, ...fields } = parsed.success;
  return fields;
};

const BUILTINS: readonly HarnessProfileFileInput[] = [
  fileOf("pi", "builtin", { label: "Pi", harness: "pi" }),
  fileOf("pi-bare", "builtin", {
    label: "Bare Pi",
    basedOnHarnessProfile: "pi",
    extensions: { mode: "none" },
    skills: { mode: "none" },
  }),
  fileOf("opencode", "builtin", { label: "opencode", harness: "opencode" }),
  fileOf("claude", "builtin", { label: "Claude Code", harness: "claude" }),
  fileOf("antigravity", "builtin", { label: "Antigravity", harness: "antigravity" }),
];

const discoveryOf = (files: readonly HarnessProfileFileInput[]): HarnessProfileDiscovery =>
  mergeHarnessProfileFiles([...BUILTINS, ...files], TEST_CATALOG);

const resolved = (
  discovery: HarnessProfileDiscovery,
  id: string,
  overlay?: HarnessProfileFields,
): ResolvedHarnessProfile => {
  const result = resolveHarnessProfile(discovery, id, overlay);
  if (Result.isFailure(result)) throw new Error(describeHarnessProfileError(result.failure));
  return result.success;
};

const failureOf = (
  result: Result.Result<unknown, HarnessProfileResolutionError>,
): HarnessProfileResolutionError => {
  if (Result.isSuccess(result)) throw new Error("expected a failure");
  return result.failure;
};

test("a user harness inherits the chain, and its overlay merges on top", () => {
  const discovery = discoveryOf([
    fileOf("review-env", "workspace", {
      label: "Review environment",
      basedOnHarnessProfile: "pi-bare",
      skills: { exclude: ["spiega"] },
      extensions: { include: ["some-extension"] },
    }),
  ]);
  const found = resolved(discovery, "review-env", overlayOf({ model: "deepseek/flash", effort: "low" }));
  expect(found.harness).toBe("pi");
  expect(found.key).toBe("workspace:review-env");
  expect(found.chain.map((link) => link.id)).toEqual(["review-env", "pi-bare", "pi"]);
  // The mode is inherited from pi-bare; the user's lists append to it.
  expect(found.fields.skills).toEqual({ mode: "none", include: [], exclude: ["spiega"] });
  expect(found.fields.extensions).toEqual({ mode: "none", include: ["some-extension"], exclude: [] });
  expect(found.fields.model).toBe("deepseek/flash");
  expect(found.fields.effort).toBe("low");
  expect(found.warnings).toEqual([]);
});

test("an opencode harness warns about the fields only pi acts on", () => {
  const discovery = discoveryOf([
    fileOf("oc-env", "workspace", {
      label: "Open environment",
      basedOnHarnessProfile: "opencode",
      effort: "high",
      skills: { exclude: ["spiega"] },
    }),
  ]);
  const found = resolved(discovery, "oc-env", overlayOf({ model: "some/model" }));
  expect(found.harness).toBe("opencode");
  const fields = found.warnings.map((warning) => (warning.kind === "unsupported-field" ? warning.field : ""));
  expect(fields.sort()).toEqual(["effort", "skills"]);
  expect(found.warnings.every((warning) => warning.kind === "unsupported-field")).toBe(true);
});

test("a claude harness applies model and effort, and warns about the rest", () => {
  const discovery = discoveryOf([
    fileOf("claude-env", "workspace", {
      label: "Claude environment",
      basedOnHarnessProfile: "claude",
      effort: "high",
      instructions: "Be brief.",
      mcp: { mode: "none" },
    }),
  ]);
  const found = resolved(discovery, "claude-env", overlayOf({ model: "opus" }));
  expect(found.harness).toBe("claude");
  expect(found.fields.effort).toBe("high");
  const fields = found.warnings.map((warning) => (warning.kind === "unsupported-field" ? warning.field : ""));
  expect(fields.sort()).toEqual(["instructions", "mcp"]);
  expect(found.warnings.map((warning) => warning.message)).toContain(
    "instructions are not supported for claude yet",
  );
});

test("a claude harness reports an effort level claude does not accept", () => {
  const discovery = discoveryOf([
    fileOf("claude-off", "workspace", {
      label: "Claude off",
      basedOnHarnessProfile: "claude",
      effort: "off",
    }),
  ]);
  const found = resolved(discovery, "claude-off");
  expect(found.warnings.map((warning) => warning.message)).toEqual([
    'effort "off" is not one claude accepts (low, medium, high, xhigh, max): it is not passed',
  ]);
});

test("an antigravity harness applies model and effort, and reports a level agy does not accept", () => {
  const discovery = discoveryOf([
    fileOf("agy-env", "workspace", {
      label: "agy environment",
      basedOnHarnessProfile: "antigravity",
      effort: "xhigh",
      skills: { mode: "none" },
    }),
    fileOf("agy-minimal", "workspace", {
      label: "agy minimal",
      basedOnHarnessProfile: "antigravity",
      effort: "minimal",
    }),
  ]);
  const found = resolved(discovery, "agy-env", overlayOf({ model: "gemini-4-neon" }));
  expect(found.harness).toBe("antigravity");
  expect(found.fields.effort).toBe("xhigh");
  expect(found.warnings.map((warning) => warning.message)).toEqual([
    "skills are not supported for antigravity yet",
  ]);
  expect(resolved(discovery, "agy-minimal").warnings.map((warning) => warning.message)).toEqual([
    'effort "minimal" is not one agy accepts (low, medium, high, xhigh, max): it is not passed',
  ]);
});

test("a chain that cannot run is an error naming it", () => {
  const discovery = discoveryOf([
    fileOf("cycle-a", "workspace", { label: "A", basedOnHarnessProfile: "cycle-b" }),
    fileOf("cycle-b", "workspace", { label: "B", basedOnHarnessProfile: "cycle-a" }),
    fileOf("switches", "workspace", { label: "Switch", basedOnHarnessProfile: "pi", harness: "opencode" }),
    fileOf("rootless", "workspace", { label: "Rootless" }),
    fileOf("missing-base", "workspace", { label: "Missing", basedOnHarnessProfile: "nope" }),
    fileOf("named-profile", "workspace", {
      label: "Named",
      basedOnHarnessProfile: "pi",
      harness: "review-env",
    }),
  ]);

  // A name no harness has, usually a profile's id written in `harness:`: said before any switch.
  const noHarness = failureOf(resolveHarnessProfile(discovery, "named-profile"));
  expect(noHarness.kind).toBe("unknown-harness");
  expect(describeHarnessProfileError(noHarness)).toContain('"review-env", which Corvi does not know');
  expect(describeHarnessProfileError(noHarness)).toContain("basedOnHarnessProfile");

  const unknown = failureOf(resolveHarnessProfile(discovery, "nope"));
  expect(unknown.kind).toBe("unknown-harness-profile");
  expect(describeHarnessProfileError(unknown)).toContain("unknown harness");

  const missing = failureOf(resolveHarnessProfile(discovery, "missing-base"));
  expect(missing.kind).toBe("unknown-harness-profile");
  expect(missing.chain).toEqual(["missing-base", "nope"]);

  const cycle = failureOf(resolveHarnessProfile(discovery, "cycle-a"));
  expect(cycle.kind).toBe("cycle");
  expect(cycle.chain).toEqual(["cycle-a", "cycle-b", "cycle-a"]);

  const switching = failureOf(resolveHarnessProfile(discovery, "switches"));
  expect(switching.kind).toBe("harness-switch");
  if (switching.kind === "harness-switch") expect(switching.harnesses).toEqual(["opencode", "pi"]);

  // A user file without `harness:` is based on the built-in pi, not refused.
  expect(resolved(discovery, "rootless").chain.map((link) => link.id)).toEqual(["rootless", "pi"]);
  expect(resolved(discovery, "rootless").harness).toBe("pi");

  const noAgent = discoveryOf([
    fileOf("bare-root", "builtin", { label: "No agent" }),
    fileOf("child", "workspace", { label: "Child", basedOnHarnessProfile: "bare-root" }),
  ]);
  expect(failureOf(resolveHarnessProfile(noAgent, "child")).kind).toBe("missing-harness");
});

test("an id several repositories define is ambiguous unless the referrer owns one", () => {
  const files = [
    fileOf("env", "repository", { label: "A env", basedOnHarnessProfile: "pi-bare" }, "a"),
    fileOf("env", "repository", { label: "B env", basedOnHarnessProfile: "pi-bare" }, "b"),
    fileOf("reviewer", "workspace", { label: "Workspace", basedOnHarnessProfile: "env" }),
    fileOf("local", "repository", { label: "Local", basedOnHarnessProfile: "env" }, "a"),
  ];
  const discovery = discoveryOf(files);

  const ambiguous = failureOf(resolveHarnessProfile(discovery, "reviewer"));
  expect(ambiguous.kind).toBe("ambiguous-harness-profile");
  if (ambiguous.kind === "ambiguous-harness-profile") {
    expect(ambiguous.keys).toEqual(["repository:a:env", "repository:b:env"]);
  }

  const local = resolveHarnessProfileByKey(discovery, "repository:a:local");
  expect(Result.isSuccess(local)).toBe(true);
  if (Result.isSuccess(local)) {
    expect(local.success.chain.map((link) => link.key)).toEqual([
      "repository:a:local",
      "repository:a:env",
      "builtin:pi-bare",
      "builtin:pi",
    ]);
  }
});

test("a repository file shadows a general one; two repositories keep their own", () => {
  const discovery = discoveryOf([
    fileOf("reviewer", "workspace", { label: "Workspace", basedOnHarnessProfile: "pi" }),
    fileOf("reviewer", "repository", { label: "Orders", basedOnHarnessProfile: "pi" }, "orders-api"),
    fileOf("reviewer", "repository", { label: "Billing", basedOnHarnessProfile: "pi" }, "billing"),
  ]);
  expect(discovery.profiles.map((found) => found.key).sort()).toEqual([
    "builtin:antigravity",
    "builtin:claude",
    "builtin:opencode",
    "builtin:pi",
    "builtin:pi-bare",
    "repository:billing:reviewer",
    "repository:orders-api:reviewer",
  ]);
});

test("a pinned key that disappeared is an unknown harness, and an unreadable file is skipped", () => {
  const discovery = mergeHarnessProfileFiles(
    [...BUILTINS, { id: "broken", source: "workspace", text: "", readable: false }],
    TEST_CATALOG,
  );
  const gone = failureOf(resolveHarnessProfileByKey(discovery, "workspace:gone"));
  expect(gone.kind).toBe("unknown-harness-profile");
  expect(describeHarnessProfileError(gone)).toContain("workspace:gone");
  expect(discovery.skipped.map((file) => file.key)).toEqual(["workspace:broken"]);
  expect(discovery.skipped[0]?.reasons.join("; ")).toContain("cannot read");
});

test("a workspace's copy of a built-in hides it, based on it without saying so", () => {
  const discovery = discoveryOf([
    fileOf("claude", "workspace", { label: "Our Claude", harness: "claude", effort: "high" }),
    fileOf("mine", "workspace", { label: "Mine", basedOnHarnessProfile: "claude" }),
  ]);
  const keys = discovery.profiles.map((found) => found.key);
  expect(keys).toContain("workspace:claude");
  expect(keys).not.toContain("builtin:claude");
  const copy = resolved(discovery, "claude");
  expect(copy.harness).toBe("claude");
  expect(copy.chain.map((link) => link.key)).toEqual(["workspace:claude", "builtin:claude"]);
  // What names it by name is based on the copy; its key still names the shipped one.
  expect(resolved(discovery, "mine").fields.effort).toBe("high");
  expect(resolved(discovery, "builtin:claude").chain.map((link) => link.key)).toEqual(["builtin:claude"]);
});

test("a copy of the default base leaves every other chain ending at the shipped one", () => {
  const discovery = discoveryOf([
    fileOf("pi", "workspace", { label: "Our Pi", basedOnHarnessProfile: "pi-bare" }),
    fileOf("plain", "workspace", { label: "Plain" }),
  ]);
  // A built-in's own base is a built-in, so the copy can be based on one that is based on `pi`.
  expect(resolved(discovery, "pi").chain.map((link) => link.key)).toEqual([
    "workspace:pi",
    "builtin:pi-bare",
    "builtin:pi",
  ]);
  expect(resolved(discovery, "plain").chain.map((link) => link.key)).toEqual([
    "workspace:plain",
    "builtin:pi",
  ]);
  // One that names itself is a loop, and said.
  const itself = resolveHarnessProfile(
    discoveryOf([fileOf("pi", "workspace", { label: "Ours", basedOnHarnessProfile: "pi" })]),
    "pi",
  );
  expect(failureOf(itself).kind).toBe("cycle");
});

test("a repository's file cannot take a built-in's name", () => {
  const discovery = discoveryOf([fileOf("pi", "repository", { label: "Theirs", harness: "pi" }, "api")]);
  expect(discovery.all.some((found) => found.source === "repository")).toBe(false);
  expect(discovery.skipped[0]?.reasons.join("; ")).toContain("built-in harness profile's name");
  expect(resolved(discovery, "pi").chain.map((link) => link.key)).toEqual(["builtin:pi"]);
});

test("a chain link carries where it came from", () => {
  const discovery = discoveryOf([
    fileOf("mine", "workspace", { label: "Mine", basedOnHarnessProfile: "pi" }, "personal"),
  ]);
  const found = resolved(discovery, "mine");
  expect(found.chain.map((link) => link.source)).toEqual(["workspace", "builtin"]);
  expect(found.chain[0]?.sourceLabel).toBe("personal");
});

test("harness: is trimmed like every other word, and a blank one is no harness", () => {
  const padded = parseHarnessProfileFields({ harness: " pi " });
  expect(Result.isSuccess(padded) && padded.success.harness).toBe("pi");
  const blank = parseHarnessProfileFields({ harness: "   " });
  expect(Result.isFailure(blank) && blank.failure.reasons).toContain("harness: a harness id");
});

test("a program no implementation has reads as one sentence, with or without a chain", () => {
  expect(
    describeHarnessProfileError({ kind: "unknown-harness", harness: "review-env", chain: [] }),
  ).toStartWith('the profile runs harness "review-env", which Corvi does not know');
  expect(
    describeHarnessProfileError({ kind: "unknown-harness", harness: "x", chain: ["mine", "pi"] }),
  ).toStartWith('harness profile chain mine → pi runs harness "x"');
});
