import { rm } from "node:fs/promises";
import { basename } from "node:path";
import { Effect } from "effect";
import {
  checkoutSpecProblem,
  duplicateRepoNames,
  FORMAT_VERSION,
  IDEATION,
  type Change,
  slugFor,
  type ChangeDraft,
} from "@corvi/changes/record";
import { DecodeError, InternalError } from "@corvi/contracts/errors";
import { ChangeFormatTooNew } from "@corvi/changes/errors";
import { messageOf } from "../../capabilities/effect/support.ts";
import { readOpenProject } from "../../projects/server/store.ts";
import { workspaceOf } from "../../workspace/server/index.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { ChangeAlreadyExists, InvalidChangeDraft } from "../errors.ts";
import { currentDirOf, readChange, writeChange } from "./store.ts";

/** The core's creation input: the plain draft the wizard collected and the `change:creating`
 * hooks transformed. Without an id the title makes one. */
export type CreateChangeInput = Omit<ChangeDraft, "id"> & { readonly id?: string };

/** Create a change from an already-transformed draft. Every invariant is re-checked here — the
 * id shape, the repository list, the starting state — so a hook's patch is applied by the
 * caller and then validated by the core before anything is written: an extension may suggest,
 * never bypass. */
export const createChange = (
  input: CreateChangeInput,
): Effect.Effect<Change, ChangeFormatTooNew | InvalidChangeDraft | ChangeAlreadyExists | DecodeError> =>
  Effect.gen(function* () {
    const id = (input.id ?? slugFor(input.title ?? "")).trim();
    if (input.id === undefined && !id) {
      return yield* new InvalidChangeDraft({ message: "the title needs a letter or a digit" });
    }
    if (!id || id !== basename(id) || id.startsWith(".")) {
      return yield* new InvalidChangeDraft({ message: `invalid change id: ${input.id}` });
    }
    if (yield* readChange(id)) {
      return yield* new ChangeAlreadyExists({ changeId: id, message: `change already exists: ${id}` });
    }
    // Two creation states: an idea, which needs nothing but a plan, and a change created ready
    // to work, which needs somewhere to work. A finished state is not something you create into.
    const state = input.state ?? "Implementation";
    if (state !== IDEATION && state !== "Implementation") {
      return yield* new InvalidChangeDraft({
        message: `a change is created as ${IDEATION} or Implementation, not ${state}`,
      });
    }
    const checkouts = (input.checkouts ?? [])
      .map((spec) => ({ ...spec, path: spec.path.trim() }))
      .filter((spec) => spec.path);
    for (const spec of checkouts) {
      const problem = checkoutSpecProblem(spec);
      if (problem) return yield* new InvalidChangeDraft({ message: problem });
    }
    if (state !== IDEATION && checkouts.length === 0) {
      return yield* new InvalidChangeDraft({ message: "select at least one repository" });
    }
    // Every repository is filed in the change directory under its own name, so two paths with the
    // same name would collide there — a worktree on top of a worktree, or two browse links.
    const duplicate = duplicateRepoNames(checkouts.map((spec) => spec.path));
    if (duplicate.length) {
      return yield* new InvalidChangeDraft({
        message:
          `two repositories share the name ${duplicate.join(", ")}: Corvi files each repository ` +
          `under its own name in the change directory`,
      });
    }
    const workspace = input.workspace?.trim() || undefined;
    const project = input.project?.trim() || undefined;
    if (project !== undefined) {
      yield* readOpenProject(workspaceOf({ workspace }).id, project).pipe(
        Effect.mapError((error) => new InvalidChangeDraft({ message: error.message })),
      );
    }
    const title = input.title?.trim();
    const change: Change = {
      id,
      branch: input.branch?.trim() || id,
      checkouts,
      extensions: input.extensions,
      // The context it was made in. Unknown means the first workspace, where every change
      // without one belongs.
      workspace,
      ...(project === undefined ? {} : { project }),
      // A name typed in the wizard is yours, so a ticket source never overwrites it later.
      ...(title ? { title, titleEdited: true } : {}),
      ...(input.userHarnessProfile?.trim() ? { userHarnessProfile: input.userHarnessProfile.trim() } : {}),
      ...(input.subagentHarnessProfile?.trim()
        ? { subagentHarnessProfile: input.subagentHarnessProfile.trim() }
        : {}),
      state,
      createdAt: new Date().toISOString(),
      // A change created ready to work has already started. Recording the fact here is what stops
      // a later `Ideation` round-trip from running the ticket move for work that began at creation.
      ...(state !== IDEATION ? { startedAt: new Date().toISOString() } : {}),
      formatVersion: FORMAT_VERSION,
    };
    // The record that was written, with the revision the write gave it, not the draft.
    const written = yield* writeChange(change);
    recordEvent({
      kind: "change.created",
      change: written.id,
      title: `${written.title ?? written.id} was created`,
    });
    return written;
  });

/** Remove a change this caller has only just created, directory and all, because what had to follow
 * failed. Only before its checkouts are made: from then on it may hold work, and cancelling it is the
 * way out. */
export const discardNewChange = (id: string): Effect.Effect<void, InternalError> =>
  Effect.gen(function* () {
    const directory = yield* currentDirOf(id);
    if (directory === null) return;
    yield* Effect.tryPromise({
      try: () => rm(directory, { recursive: true, force: true }),
      catch: (cause) =>
        new InternalError({ message: `could not remove the change ${id}: ${messageOf(cause)}` }),
    });
  });
