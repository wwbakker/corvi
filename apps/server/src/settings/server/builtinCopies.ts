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
 * its text becomes the body of `brief.prompt.md` at the same scope — global, or a workspace's own — when
 * that file is missing or still the untouched copy, and the key leaves the config file.
 *
 * It also brings untouched copies up to date when the shipped text changes: a global or workspace
 * copy that is still exactly an earlier shipped text (its hash is in `SHIPPED_TEXTS`) is replaced by
 * the new one; an edited copy is left alone.
 *
 * A copy lands in the kind's folder (`actions/brief.prompt.md`); a file you moved elsewhere is
 * yours, and no refresh follows it.
 *
 * Runs once at server start, inside the config file's serialized mutation, so two starts cannot
 * both copy and a settings save cannot write back a stale record. The type extensions are given
 * first (`typedFiles.ts`), so a copy never lands beside an old-named file of the same id.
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
  WORKFLOW_STEPS_DIR,
  WORKFLOW_TEMPLATES_DIR,
} from "@corvi/change-workflow/node";
import { CONFIG_FILE_EXTENSIONS } from "@corvi/contracts/config-files";
import { WorkspaceId, type BuiltinCopyKind, type BuiltinsCopiedDto } from "@corvi/contracts/config";
import type { ConfigFile } from "@corvi/configuration/config";
import { splitFrontmatter } from "@corvi/actions/model";
import { configFileIntact, configPath, updateConfigFile } from "../../workspace/server/index.ts";
import { SHIPPED_TEXTS } from "./shippedTexts.ts";
import { withTypedFiles } from "./typedFiles.ts";

type Kind = {
  readonly kind: BuiltinCopyKind;
  /** The folder under the config directory (and a workspace's) the kind's files live in. */
  readonly dirName: string;
  /** The type extensions its files have: an action is a script or a prompt. */
  readonly extensions: readonly string[];
  readonly builtinDir: () => string;
};

const KINDS: readonly Kind[] = [
  {
    kind: "actions",
    dirName: "actions",
    extensions: [CONFIG_FILE_EXTENSIONS.script, CONFIG_FILE_EXTENSIONS.prompt],
    builtinDir: builtinActionsDir,
  },
  {
    kind: "workflow-templates",
    dirName: WORKFLOW_TEMPLATES_DIR,
    extensions: [CONFIG_FILE_EXTENSIONS.workflow],
    builtinDir: builtinWorkflowTemplatesDir,
  },
  {
    kind: "workflow-steps",
    dirName: WORKFLOW_STEPS_DIR,
    extensions: [CONFIG_FILE_EXTENSIONS.step],
    builtinDir: builtinWorkflowStepsDir,
  },
  {
    kind: "subagents",
    dirName: "subagents",
    extensions: [CONFIG_FILE_EXTENSIONS.subagent],
    builtinDir: builtinSubagentProfilesDir,
  },
];

/** The files a kind ships: each one's id (the record's) and its file name. */
const shippedFiles = (kind: Kind): readonly { readonly id: string; readonly name: string }[] => {
  try {
    return readdirSync(kind.builtinDir())
      .flatMap((name) => {
        const extension = kind.extensions.find((one) => name.endsWith(one) && name.length > one.length);
        return extension === undefined ? [] : [{ id: name.slice(0, -extension.length), name }];
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
};

const shippedText = (kind: Kind, name: string): string => readFileSync(join(kind.builtinDir(), name), "utf8");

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
  const shipped = readFileSync(join(builtinActionsDir(), "brief.prompt.md"), "utf8");
  const split = splitFrontmatter(shipped);
  return split === undefined ? body : `---\n${split.frontmatter}\n---\n${body}`;
};

/** Move one scope's `ideationPrompt` into its `brief.prompt.md`, unless that file is already the user's. */
const retirePrompt = (prompt: string | undefined, briefPath: string): void => {
  if (prompt === undefined || prompt.trim() === "") return;
  const existing = readIfThere(briefPath);
  const shipped = readFileSync(join(builtinActionsDir(), "brief.prompt.md"), "utf8");
  if (existing === undefined || existing === shipped) writeOwnerOnly(briefPath, briefWith(prompt));
};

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

/** Replace each copy that is still an earlier shipped text with the one shipped now. */
const updateUntouchedCopies = (configDir: string): void => {
  for (const kind of KINDS) {
    const dirs = scopeDirs(configDir, kind.dirName);
    for (const { id, name } of shippedFiles(kind)) {
      const shipped = shippedText(kind, name);
      const everShipped = SHIPPED_TEXTS[kind.kind][id] ?? [];
      for (const dir of dirs) {
        const path = join(dir, name);
        const existing = readIfThere(path);
        if (existing === undefined || existing === shipped) continue;
        if (everShipped.includes(sha256(existing))) writeOwnerOnly(path, shipped);
      }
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
    const fresh = shippedFiles(kind).filter(({ id }) => !copied[kind.kind].includes(id));
    for (const { name } of fresh) {
      const path = join(configDir, kind.dirName, name);
      if (!existsSync(path)) writeOwnerOnly(path, shippedText(kind, name));
    }
    if (fresh.length > 0) {
      copied[kind.kind] = [...copied[kind.kind], ...fresh.map(({ id }) => id)];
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
      retirePrompt(prompt, join(configDir, "workspaces", entry.id, "actions", "brief.prompt.md"));
    }
    changed = true;
    // Settings that held only the prompt go with it, rather than staying behind as `{}`.
    const { settings: _settings, ...without } = workspace as Record<string, unknown>;
    return Object.keys(rest).length === 0 ? without : { ...without, settings: rest };
  });
  if (current.ideationPrompt !== undefined) {
    retirePrompt(current.ideationPrompt, join(configDir, "actions", "brief.prompt.md"));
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
  yield* updateConfigFile((current) =>
    withBuiltinsCopied(withTypedFiles(current, dirname(configPath())), dirname(configPath())),
  );
});
