/**
 * The shipped actions, workflow templates, workflow steps and subagent profiles, copied into the
 * global folder once so they are yours to edit — and from then on, never read from where they
 * ship. A shipped subagent profile is turned off (`enabled: false` in its own file): it is offered
 * to agents only once you switch it on.
 *
 * The config file records which ids were copied, per kind (`builtinsCopied`): a built-in is copied
 * the first time this runs after it ships, never twice. A file you deleted stays deleted, a file
 * you edited is never overwritten, and a global file that already has the id is left alone (the
 * id is still recorded: yours is the copy).
 *
 * It also retires the `ideationPrompt` setting, which used to replace the `brief` action's body:
 * its text becomes the body of `brief.md` at the same scope — global, or a workspace's own — when
 * that file is missing or still the untouched copy, and the key leaves the config file.
 *
 * It also brings untouched copies of shipped texts that changed up to date (the review
 * instructions, which used to name `builtin:reviewer`, and the plan step). A global or workspace
 * copy that is still exactly an old shipped text (by its pinned hash) is replaced by the new one;
 * an edited copy is left alone.
 *
 * Runs once at server start, inside the config file's serialized mutation, so two starts cannot
 * both copy and a settings save cannot write back a stale record.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect, Schema } from "effect";

import { builtinActionsDir } from "@corvi/actions/node";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import {
  builtinWorkflowStepsDir,
  builtinWorkflowTemplatesDir,
  WORKFLOW_STEP_EXTENSION,
  WORKFLOW_STEPS_DIR,
  WORKFLOW_TEMPLATE_EXTENSION,
  WORKFLOW_TEMPLATES_DIR,
} from "@corvi/change-workflow/node";
import { WorkspaceId, type BuiltinCopyKind, type BuiltinsCopiedDto } from "@corvi/contracts/config";
import type { ConfigFile } from "@corvi/configuration/config";
import { splitFrontmatter } from "@corvi/actions/model";
import { configFileIntact, configPath, updateConfigFile } from "../../workspace/server/index.ts";

type Kind = {
  readonly kind: BuiltinCopyKind;
  /** The folder under the config directory (and a workspace's) the kind's files live in. */
  readonly dirName: string;
  readonly extension: string;
  readonly builtinDir: () => string;
};

const WORKFLOW_TEMPLATES: Kind = {
  kind: "workflow-templates",
  dirName: WORKFLOW_TEMPLATES_DIR,
  extension: WORKFLOW_TEMPLATE_EXTENSION,
  builtinDir: builtinWorkflowTemplatesDir,
};

const WORKFLOW_STEPS: Kind = {
  kind: "workflow-steps",
  dirName: WORKFLOW_STEPS_DIR,
  extension: WORKFLOW_STEP_EXTENSION,
  builtinDir: builtinWorkflowStepsDir,
};

const KINDS: readonly Kind[] = [
  { kind: "actions", dirName: "actions", extension: ".md", builtinDir: builtinActionsDir },
  WORKFLOW_TEMPLATES,
  WORKFLOW_STEPS,
  { kind: "subagents", dirName: "subagents", extension: ".md", builtinDir: builtinSubagentProfilesDir },
];

const shippedIds = (kind: Kind): readonly string[] => {
  try {
    return readdirSync(kind.builtinDir())
      .filter((name) => name.endsWith(kind.extension))
      .map((name) => name.slice(0, -kind.extension.length))
      .sort();
  } catch {
    return [];
  }
};

const shippedText = (kind: Kind, id: string): string =>
  readFileSync(join(kind.builtinDir(), `${id}${kind.extension}`), "utf8");

/** Owner-only, like the config file and every file the pages write. */
const writeOwnerOnly = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
};

const readIfThere = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** The shipped brief with another body: the legacy setting's text under the brief's frontmatter. */
const briefWith = (body: string): string => {
  const shipped = readFileSync(join(builtinActionsDir(), "brief.md"), "utf8");
  const split = splitFrontmatter(shipped);
  return split === undefined ? body : `---\n${split.frontmatter}\n---\n${body}`;
};

/** Move one scope's `ideationPrompt` into its `brief.md`, unless that file is already the user's. */
const retirePrompt = (prompt: string | undefined, briefPath: string): void => {
  if (prompt === undefined || prompt.trim() === "") return;
  const existing = readIfThere(briefPath);
  const shipped = readFileSync(join(builtinActionsDir(), "brief.md"), "utf8");
  if (existing === undefined || existing === shipped) writeOwnerOnly(briefPath, briefWith(prompt));
};

/** The shipped files whose text changed since they were copied, by the SHA-256 of each exact
 * earlier version: a copy with one of these hashes was never touched, and becomes the text that
 * ships now. Pinned, so a later edit of the shipped file cannot quietly stop the update. The review
 * texts used to name `builtin:reviewer`; the plan step learned to ask through the inbox, then to
 * check a dependency's names in its installed source; the commit step learned that a pull request
 * which cannot merge runs no CI; the implement step hands the checks it ran to the review, which
 * tells its reviewer not to run them all again; the plan step looks at what landed since a report,
 * and for the production race behind a flaky test; the review step learned that a long await
 * belongs in a background shell; both review steps list their outcomes; the commit step learned that
 * a finished job can stay listed as in progress; the review step learned that a failed turn is not a
 * review; the plan step says what shows each part is done, for the review to judge against. */
const SHIPPED_UPDATES: readonly {
  readonly kind: Kind;
  readonly id: string;
  readonly before: readonly string[];
}[] = [
  {
    kind: WORKFLOW_STEPS,
    id: "agent-review",
    before: [
      "6aa0ce202c1c849757dd03d879c339d0c6a441044cc3ce4ddb511e17eceb9d3a",
      "5287e64b55fe038cf5b1abfbb87a7a7d76a494f525023ee84a27c2a4658f9bcb",
      "961be848bed11400e3622e39547e63a16bc5ab1bb0bf4c595cf6b12bf743990f",
      "f0e8214cee1afa71c666aec77f75ec0ffc8ae5efdc92ff5bc34e200afd4a2c00",
      "d322a8b37a8ea429d17923a9710d1074ed448db7ac23de60ee7456d1b321f760",
    ],
  },
  {
    kind: WORKFLOW_STEPS,
    id: "human-review",
    before: ["b28bf79c6b5b249fe7b12354ef335b7496b48cea53d189e0880879a9e5f5b528"],
  },
  {
    kind: WORKFLOW_TEMPLATES,
    id: "feature",
    before: ["beafed50696e0f6b8dc5e329d0b87ecf08ff3dceafbed7c90e2398969e78da60"],
  },
  {
    kind: WORKFLOW_STEPS,
    id: "plan",
    before: [
      "bdf82f57f5733291b032898b06bd4186f3f64641c8d559a75de485e36601fb3e",
      "54f395591a3ce3dd4c680fba3554cfae9d09f272a2d397ea8ca845a84808fa3d",
      "37271e492d553a31434dd240afce79b9003fb5e34f7abea8af1bc90a63c29413",
      "23bef83eb7b84871b40b300191e8ef3e3096a6dc4a11da15f234aeeea6520f60",
    ],
  },
  {
    kind: WORKFLOW_STEPS,
    id: "implement",
    before: ["4949c6fad0115e3ba6e30a5759727912631164be56ec8ff4e97b626b37e720de"],
  },
  {
    kind: WORKFLOW_STEPS,
    id: "commit-pr-checks",
    before: [
      "f9c6d79f987cada79880e6fac5b7956cfb20efabd38c372572e0c1b8c8b52cb0",
      "8932b0a33a96a0f0dfedb845ddd9ca52e0b3275fc9fc8afe666dec32535c95b7",
      "143f73995d9ef15ee4147076094eb84fda88a249576f11b01122e25104b1f1e3",
    ],
  },
];

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The directories a kind's files live in: the global one and each workspace folder's. */
const scopeDirs = (configDir: string, dirName: string): readonly string[] => {
  let workspaces: readonly string[];
  try {
    workspaces = readdirSync(join(configDir, "workspaces"));
  } catch {
    workspaces = [];
  }
  return [join(configDir, dirName), ...workspaces.map((id) => join(configDir, "workspaces", id, dirName))];
};

/** Replace each copy that is still an old shipped text with the one shipped now. A
 * shipped file that is gone updates nothing. */
const updateUntouchedCopies = (configDir: string): void => {
  for (const update of SHIPPED_UPDATES) {
    const shipped = readIfThere(join(update.kind.builtinDir(), `${update.id}${update.kind.extension}`));
    if (shipped === undefined) continue;
    for (const dir of scopeDirs(configDir, update.kind.dirName)) {
      const path = join(dir, `${update.id}${update.kind.extension}`);
      const existing = readIfThere(path);
      if (existing !== undefined && update.before.includes(sha256(existing))) writeOwnerOnly(path, shipped);
    }
  }
};

/** The config file after the copy: the record extended, the legacy prompt gone. The files are
 * written as a side effect; the same object back means there was nothing to do. */
export const withBuiltinsCopied = (current: ConfigFile, configDir: string): ConfigFile => {
  updateUntouchedCopies(configDir);
  let changed = false;
  const copied: Record<BuiltinCopyKind, readonly string[]> = {
    actions: current.builtinsCopied?.actions ?? [],
    "workflow-templates": current.builtinsCopied?.["workflow-templates"] ?? [],
    "workflow-steps": current.builtinsCopied?.["workflow-steps"] ?? [],
    subagents: current.builtinsCopied?.subagents ?? [],
  };
  for (const kind of KINDS) {
    const fresh = shippedIds(kind).filter((id) => !copied[kind.kind].includes(id));
    for (const id of fresh) {
      const path = join(configDir, kind.dirName, `${id}${kind.extension}`);
      if (!existsSync(path)) writeOwnerOnly(path, shippedText(kind, id));
    }
    if (fresh.length > 0) {
      copied[kind.kind] = [...copied[kind.kind], ...fresh];
      changed = true;
    }
  }

  // The legacy prompt, at the global scope and in each workspace that set its own. The entries
  // are decoded loosely (one mangled entry must not cost the file), so each is checked here: only
  // a workspace with a usable id and settings gets a file written under its folder.
  const workspaces = current.workspaces?.map((workspace: unknown) => {
    if (typeof workspace !== "object" || workspace === null) return workspace;
    const entry = workspace as { id?: unknown; settings?: unknown };
    const settings = entry.settings;
    if (typeof settings !== "object" || settings === null || !("ideationPrompt" in settings))
      return workspace;
    const { ideationPrompt: prompt, ...rest } = settings as { ideationPrompt?: unknown };
    if (typeof prompt === "string" && Schema.is(WorkspaceId)(entry.id)) {
      retirePrompt(prompt, join(configDir, "workspaces", entry.id, "actions", "brief.md"));
    }
    changed = true;
    // Settings that held only the prompt go with it, rather than staying behind as `{}`.
    const { settings: _settings, ...without } = workspace as Record<string, unknown>;
    return Object.keys(rest).length === 0 ? without : { ...without, settings: rest };
  });
  if (current.ideationPrompt !== undefined) {
    retirePrompt(current.ideationPrompt, join(configDir, "actions", "brief.md"));
    changed = true;
  }

  if (!changed) return current;
  const { ideationPrompt: _retired, ...rest } = current;
  const builtinsCopied: BuiltinsCopiedDto = copied;
  // The entries go back as they came (mangled ones untouched): the type is the decoder's promise,
  // not what a hand-edited file holds.
  const kept = workspaces as ConfigFile["workspaces"];
  return { ...rest, ...(kept === undefined ? {} : { workspaces: kept }), builtinsCopied };
};

/** Copy what ships and is not copied yet, and record it. A config file that does not read is
 * left alone — copying would rewrite it as one that records only the copy — and said so; the
 * copy runs on the first start after it is fixed. */
export const copyBuiltins: Effect.Effect<void> = Effect.gen(function* () {
  if (!(yield* configFileIntact())) {
    console.error(
      `${configPath()} does not read: the shipped actions, workflow files and subagent profiles were not copied`,
    );
    return;
  }
  yield* updateConfigFile((current) => withBuiltinsCopied(current, dirname(configPath())));
});
