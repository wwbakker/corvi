/** A change's browser tabs on disk (`<change>/browser-tabs.json`): reading them, and applying one
 * rule of `../model.ts` at a time.
 *
 * Every write is a read-modify-write of one small file, serialized in this process by one lock, so
 * the page following a navigation while an agent opens a tab applies one after the other. The file
 * is written through a rename, so a reader never sees half of it. A change that never opened a tab
 * has no file, which reads as none; a file that does not parse is a failure, never an empty list a
 * write would then replace. A finished change's tabs stay readable and refuse every write. */
import { Effect, Schema, Semaphore } from "effect";

import type {
  BrowserPlacementDto,
  BrowserTabDto,
  BrowserUpdateRequestDto,
  ChangeBrowserTabsDto,
} from "@corvi/contracts/browser";
import { BadRequestError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import { isFinished, type Change } from "@corvi/changes/record";

import { messageOf } from "../../capabilities/effect/support.ts";
import { readSidecar, writeSidecar } from "../../change/server/index.ts";
import { BrowserTabsFileSchema, type BrowserTabsFile } from "../file.ts";
import {
  closeTab,
  EMPTY_BROWSER_TABS,
  openTab,
  placeTabs,
  updateTab,
  type BrowserTabsRefusal,
  type Ruled,
} from "../model.ts";

/** The name the tabs file has in a change's directory. */
export const BROWSER_TABS_FILE = "browser-tabs.json";

/** One writer at a time, across every change: a write is one small file. */
const lock = Semaphore.makeUnsafe(1);

const decodeFile = Schema.decodeUnknownOption(BrowserTabsFileSchema);

const unreadable = (change: Change, why: string): InternalError =>
  new InternalError({ message: `${change.id}: ${BROWSER_TABS_FILE} could not be read: ${why}` });

const readTabsFile = (change: Change): Effect.Effect<BrowserTabsFile, InternalError> =>
  Effect.flatMap(readSidecar(change.id, BROWSER_TABS_FILE), (text) => {
    if (text.trim() === "") return Effect.succeed(EMPTY_BROWSER_TABS);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (cause) {
      return Effect.fail(unreadable(change, messageOf(cause)));
    }
    const decoded = decodeFile(raw);
    return decoded._tag === "None"
      ? Effect.fail(unreadable(change, "it is not a browser tabs file"))
      : Effect.succeed(decoded.value);
  });

const writeTabsFile = (change: Change, file: BrowserTabsFile): Effect.Effect<void, InternalError> =>
  writeSidecar(change.id, BROWSER_TABS_FILE, `${JSON.stringify(file, null, 2)}\n`, { atomic: true }).pipe(
    Effect.mapError(
      (failure) =>
        new InternalError({
          message: `${change.id}: ${BROWSER_TABS_FILE} was not written: ${failure.message}`,
        }),
    ),
  );

const refused = (refusal: BrowserTabsRefusal): BadRequestError | NotFoundError =>
  refusal.kind === "missing"
    ? new NotFoundError({ message: refusal.message })
    : new BadRequestError({ message: refusal.message });

export type BrowserTabsFailure = BadRequestError | NotFoundError | InternalError;

/** Read, apply one rule, write: the whole of it under the lock. */
const update = <A>(
  change: Change,
  rule: (file: BrowserTabsFile) => Ruled<A>,
): Effect.Effect<{ readonly file: BrowserTabsFile } & A, BrowserTabsFailure> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      if (isFinished(change)) {
        return yield* new BadRequestError({
          message: `${change.id} is finished: its browser tabs are a record`,
        });
      }
      const before = yield* readTabsFile(change);
      const applied = rule(before);
      if (!applied.ok) return yield* refused(applied.refusal);
      // A rule that changed nothing answers the file it was given: nothing to write.
      if (applied.file !== before) yield* writeTabsFile(change, applied.file);
      return applied;
    }),
  );

const viewOf = (file: BrowserTabsFile): ChangeBrowserTabsDto => ({ tabs: file.tabs });

/** The change's browser tabs, in the row's order. */
export const browserTabsOf = (change: Change): Effect.Effect<ChangeBrowserTabsDto, InternalError> =>
  Effect.map(readTabsFile(change), viewOf);

export const openBrowserTab = (
  change: Change,
  url: string,
): Effect.Effect<
  { readonly tab: BrowserTabDto; readonly tabs: readonly BrowserTabDto[] },
  BrowserTabsFailure
> =>
  Effect.map(
    update(change, (file) => openTab(file, url)),
    (applied) => ({ tab: applied.tab, tabs: applied.file.tabs }),
  );

/** Change one tab, answering whether anything changed: the page reports every navigation, and
 * one that stays where the tab already is says nothing to anyone. */
export const updateBrowserTab = (
  change: Change,
  id: string,
  request: BrowserUpdateRequestDto,
): Effect.Effect<{ readonly tab: BrowserTabDto; readonly changed: boolean }, BrowserTabsFailure> =>
  Effect.map(
    update(change, (file) => updateTab(file, id, request)),
    (applied) => ({ tab: applied.tab, changed: applied.changed }),
  );

/** Place tabs among the change's windows, in the order given (see `placeTabs`). */
export const placeBrowserTabs = (
  change: Change,
  order: readonly BrowserPlacementDto[],
): Effect.Effect<ChangeBrowserTabsDto, BrowserTabsFailure> =>
  Effect.map(
    update(change, (file) => placeTabs(file, order)),
    (applied) => viewOf(applied.file),
  );

export const closeBrowserTab = (
  change: Change,
  id: string,
): Effect.Effect<ChangeBrowserTabsDto, BrowserTabsFailure> =>
  Effect.map(
    update(change, (file) => closeTab(file, id)),
    (applied) => viewOf(applied.file),
  );
