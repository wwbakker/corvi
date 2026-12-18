/**
 * Turning a feedback entry into a change: an idea whose plan is the entry.
 *
 * The new change is created in Ideation, in the entry's workspace, with the entry's repositories
 * as its checkouts — exactly what the wizard would make of the same title, plan and repositories.
 * The images are copied into the change's directory, so the plan does not depend on the feedback
 * store; the entry is then done and points at the change.
 *
 * A change its user converts starts on a workflow, as one made in the wizard does: the workflow
 * the entry was marked for pickup with, else the workspace's default. The orchestrator's own
 * conversion attaches none here: its start does, before it opens the agent.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option } from "effect";
import { IDEATION, type CheckoutSpec } from "@corvi/changes/record";
import {
  BadRequestError,
  ConflictError,
  InternalError,
  NotFoundError,
  type CorviError,
} from "@corvi/contracts/errors";
import type { FeedbackConvertResultDto, FeedbackEntryDto } from "@corvi/contracts/feedback";
import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import {
  createChange,
  currentDirOf,
  PLAN_FILE,
  readChange,
  slugFor,
  writeSidecar,
} from "../../change/server/index.ts";
import { provisionRepositories } from "../../change/provisioning.ts";
import { runCreateScriptsFor } from "../../scripts-and-prompts/server/run.ts";
import { attachOnCreate } from "../../change-workflow/server/workflow.ts";
import { imagesDirectory, markConverted, readFeedback, type ConvertedBy } from "./store.ts";

/** Where the images go, inside the new change's directory. */
export const CHANGE_IMAGES_DIR = "feedback-images";

/** The title a change gets from an entry: the description's first line, kept short. */
export const titleOf = (entry: Pick<FeedbackEntryDto, "description">): string => {
  const line = entry.description.split("\n")[0]!.trim();
  return line.length <= 80 ? line : `${line.slice(0, 79).trimEnd()}…`;
};

/** The plan a change starts with: what the entry says, where it came from, and its images. */
export const planOf = (entry: FeedbackEntryDto): string => {
  const meta = entry.metadata;
  const facts: [string, string | undefined][] = [
    ["Kind", entry.kind],
    ["Reported by", entry.source],
    ["Reported at", entry.createdAt],
    ["Workspace", meta.workspace],
    ["Machine", meta.machine],
    ["Change", meta.changeId],
    [
      "Repositories",
      meta.repositories.length ? meta.repositories.map((spec) => spec.path).join(", ") : undefined,
    ],
    ["Harness", meta.harness],
    ["Agent", meta.agent],
    ["Session", meta.sessionName],
    ["Tags", entry.tags.length ? entry.tags.join(", ") : undefined],
    ["Feedback entry", entry.id],
  ];
  return [
    `# ${titleOf(entry)}`,
    "",
    entry.description,
    "",
    ...(entry.details ? ["## Details", "", entry.details, ""] : []),
    "## Context",
    "",
    ...facts.filter(([, value]) => value !== undefined).map(([label, value]) => `- ${label}: ${value}`),
    "",
    ...((entry.comments ?? []).length
      ? [
          "## Comments",
          "",
          ...(entry.comments ?? []).map(
            (comment) =>
              `- ${comment.agent ?? comment.source}, ${comment.createdAt}${comment.status ? `, marked ${comment.status}` : ""}: ${comment.text.replace(/\n/g, "\n  ")}`,
          ),
          "",
        ]
      : []),
    ...(entry.images.length
      ? [
          "## Images",
          "",
          ...entry.images.map((name) => `![${name}](${CHANGE_IMAGES_DIR}/${encodeURI(name)})`),
          "",
        ]
      : []),
  ].join("\n");
};

/** A change id from the title that no change has yet: `fix-x`, then `fix-x-2`, `fix-x-3`. */
const freeChangeId = (title: string): Effect.Effect<string, CorviError> =>
  Effect.gen(function* () {
    const base = slugFor(title) || "feedback";
    for (let n = 1; n < 100; n++) {
      const id = n === 1 ? base : `${base}-${n}`;
      const taken = yield* readChange(id).pipe(
        Effect.mapError((error) => new InternalError({ message: messageOf(error) })),
      );
      if (!taken) return id;
    }
    return yield* new ConflictError({ message: `no free change id for ${base}` });
  });

/** Turn the entry into an idea change. An entry already turned into one is refused. `by` says who
 * is converting it: only the orchestrator's own conversion keeps the entry's pickup mark. */
export const convertFeedback = (
  workspace: string,
  id: string,
  by: ConvertedBy = "user",
): Effect.Effect<FeedbackConvertResultDto, CorviError> =>
  Effect.gen(function* () {
    const entry = yield* readFeedback(workspace, id);
    if (entry.convertedTo) {
      return yield* new ConflictError({
        message: `feedback ${id} is already the change ${entry.convertedTo}`,
      });
    }
    if (entry.mergedInto) {
      return yield* new ConflictError({
        message: `feedback ${id} was merged into ${entry.mergedInto}: convert that one instead`,
      });
    }
    const title = titleOf(entry);
    const changeId = yield* freeChangeId(title);
    const checkouts: CheckoutSpec[] = entry.metadata.repositories.map((spec) => ({ ...spec }));
    const change = yield* createChange({ id: changeId, title, workspace, state: IDEATION, checkouts }).pipe(
      Effect.mapError((error) =>
        error._tag === "ChangeAlreadyExists"
          ? new ConflictError({ message: error.message })
          : new BadRequestError({ message: error.message }),
      ),
    );
    if (entry.images.length) {
      const from = yield* imagesDirectory(workspace, id);
      const directory = yield* currentDirOf(change.id);
      if (directory === null) return yield* new NotFoundError({ message: `the change ${change.id} is gone` });
      yield* Effect.tryPromise({
        try: async () => {
          const to = join(directory, CHANGE_IMAGES_DIR);
          await mkdir(to, { recursive: true });
          for (const name of entry.images) await copyFile(join(from, name), join(to, name));
        },
        catch: (cause) => new InternalError({ message: `could not copy the images: ${messageOf(cause)}` }),
      });
    }
    yield* writeSidecar(change.id, PLAN_FILE, planOf(entry)).pipe(
      Effect.mapError((error) => new ConflictError({ message: error.message })),
    );
    // The checkouts an idea has from creation, as the wizard's create gives them. A repository
    // that cannot be checked out is the change's to fix, not a reason to undo it: the change
    // exists and its plan is written.
    // Its new worktrees are set up as the wizard's are (`onCreate` scripts); what cannot start is
    // logged, like a checkout that failed, and the change stays.
    const run = yield* provisionRepositories(change).pipe(Effect.option);
    // After the checkouts, so a template a checkout carries can be the one attached. A template
    // that cannot be attached does not undo the change: the reason is answered with it.
    const workflowProblem = by === "user" ? yield* attachOnCreate(change, entry.pickup?.workflow) : undefined;
    if (workflowProblem !== undefined) {
      yield* Effect.sync(() => console.error(`feedback ${id} → ${change.id}: ${workflowProblem}`));
    }
    if (Option.isSome(run)) {
      for (const failure of yield* runCreateScriptsFor(change, run.value.checkedOut)) {
        yield* Effect.sync(() => console.error(`feedback ${id} → ${change.id}: ${failure.error}`));
      }
    }
    yield* Effect.sync(() => announce("changes"));
    const converted = yield* markConverted(workspace, id, change.id, by);
    yield* Effect.sync(() => announce("feedback"));
    return {
      entry: converted,
      changeId: change.id,
      ...(workflowProblem === undefined ? {} : { workflowProblem }),
    };
  });
