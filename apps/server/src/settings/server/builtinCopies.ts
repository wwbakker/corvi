/**
 * The shipped actions, workflow templates and workflow steps, copied into the global folder once
 * so they are yours to edit — and from then on, never read from where they ship.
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
 * Runs once at server start, inside the config file's serialized mutation, so two starts cannot
 * both copy and a settings save cannot write back a stale record.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import { builtinActionsDir } from "@corvi/actions/node";
import {
  builtinWorkflowStepsDir,
  builtinWorkflowTemplatesDir,
  WORKFLOW_STEP_EXTENSION,
  WORKFLOW_STEPS_DIR,
  WORKFLOW_TEMPLATE_EXTENSION,
  WORKFLOW_TEMPLATES_DIR,
} from "@corvi/change-workflow/node";
import type { BuiltinCopyKind, BuiltinsCopiedDto } from "@corvi/contracts/config";
import type { ConfigFile } from "@corvi/configuration/config";
import { splitFrontmatter } from "@corvi/actions/model";
import { configPath, updateConfigFile } from "../../workspace/server/index.ts";

type Kind = {
  readonly kind: BuiltinCopyKind;
  /** The folder under the config directory (and a workspace's) the kind's files live in. */
  readonly dirName: string;
  readonly extension: string;
  readonly builtinDir: () => string;
};

const KINDS: readonly Kind[] = [
  { kind: "actions", dirName: "actions", extension: ".md", builtinDir: builtinActionsDir },
  {
    kind: "workflow-templates",
    dirName: WORKFLOW_TEMPLATES_DIR,
    extension: WORKFLOW_TEMPLATE_EXTENSION,
    builtinDir: builtinWorkflowTemplatesDir,
  },
  {
    kind: "workflow-steps",
    dirName: WORKFLOW_STEPS_DIR,
    extension: WORKFLOW_STEP_EXTENSION,
    builtinDir: builtinWorkflowStepsDir,
  },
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

/** The config file after the copy: the record extended, the legacy prompt gone. The files are
 * written as a side effect; the same object back means there was nothing to do. */
export const withBuiltinsCopied = (current: ConfigFile, configDir: string): ConfigFile => {
  let changed = false;
  const copied: Record<BuiltinCopyKind, readonly string[]> = {
    actions: current.builtinsCopied?.actions ?? [],
    "workflow-templates": current.builtinsCopied?.["workflow-templates"] ?? [],
    "workflow-steps": current.builtinsCopied?.["workflow-steps"] ?? [],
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

  // The legacy prompt, at the global scope and in each workspace that set its own.
  const workspaces = current.workspaces?.map((workspace) => {
    const prompt = workspace.settings?.ideationPrompt;
    if (prompt === undefined) return workspace;
    retirePrompt(prompt, join(configDir, "workspaces", workspace.id, "actions", "brief.md"));
    changed = true;
    const { ideationPrompt: _retired, ...settings } = workspace.settings ?? {};
    return { ...workspace, settings };
  });
  if (current.ideationPrompt !== undefined) {
    retirePrompt(current.ideationPrompt, join(configDir, "actions", "brief.md"));
    changed = true;
  }

  if (!changed) return current;
  const { ideationPrompt: _retired, ...rest } = current;
  const builtinsCopied: BuiltinsCopiedDto = copied;
  return { ...rest, ...(workspaces === undefined ? {} : { workspaces }), builtinsCopied };
};

/** Copy what ships and is not copied yet, and record it. */
export const copyBuiltins: Effect.Effect<void> = updateConfigFile((current) =>
  withBuiltinsCopied(current, dirname(configPath())),
);
