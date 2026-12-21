/** Agents reading a browser tab: the server holds each read until a window that shows the change
 * answers it, then saves what it got.
 *
 * Only the app's window holds a tab's page, so a read is a question to the pages: the route that
 * asks registers it here and says `browser-reads` on the stream; a page in the app that has the tab
 * mounted lists the waiting reads, reads the page through its window, and answers. The first answer
 * wins, a later one is ignored, and a read nobody answers in time fails with what to do about it.
 *
 * The waiting reads are this module's own, in memory: they live as long as the request that asked,
 * which removes its read however it ends (answered, timed out, interrupted). */
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Deferred, Duration, Effect, Option } from "effect";

import type {
  BrowserPendingReadDto,
  BrowserReadKind,
  BrowserReadReplyDto,
  BrowserReadResultDto,
} from "@corvi/contracts/browser";
import { BadRequestError, ConflictError, InternalError } from "@corvi/contracts/errors";

import { messageOf } from "../../capabilities/effect/support.ts";

/** How long a read waits for a window: a capture takes well under a second, a window that is there
 * answers at once. */
const BROWSER_READ_TIMEOUT = Duration.seconds(10);

/** The folder in a change's directory where screenshots are saved, and how many it keeps. */
export const BROWSER_CAPTURES_DIR = "browser-captures";
const CAPTURES_KEPT = 20;

type Waiting = {
  readonly read: BrowserPendingReadDto;
  readonly answer: Deferred.Deferred<BrowserReadReplyDto>;
};

/** The reads waiting for an answer, per change. */
const waiting = new Map<string, Map<string, Waiting>>();

/** The reads a window can answer for one change, oldest first. */
export const pendingBrowserReads = (changeId: string): readonly BrowserPendingReadDto[] =>
  [...(waiting.get(changeId)?.values() ?? [])].map((one) => one.read);

/** A window's answer. Whether it was the one taken: a read already answered, or no longer waited
 * for, takes no other. */
export const answerBrowserRead = (
  changeId: string,
  request: string,
  reply: BrowserReadReplyDto,
): Effect.Effect<boolean> => {
  const one = waiting.get(changeId)?.get(request);
  return one === undefined ? Effect.succeed(false) : Deferred.succeed(one.answer, reply);
};

/** Save a screenshot under the change's directory, keeping the newest few. */
const saveCapture = (directory: string, tab: string, png: string): Effect.Effect<string, InternalError> =>
  Effect.tryPromise({
    try: async () => {
      const folder = join(directory, BROWSER_CAPTURES_DIR);
      await mkdir(folder, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      // Named by the time first, so the names sort oldest first.
      const path = join(folder, `${stamp}-${tab}.png`);
      await writeFile(path, Buffer.from(png, "base64"));
      const saved = (await readdir(folder)).filter((name) => name.endsWith(".png")).sort();
      for (const old of saved.slice(0, Math.max(0, saved.length - CAPTURES_KEPT))) {
        await rm(join(folder, old), { force: true });
      }
      return path;
    },
    catch: (cause) => new InternalError({ message: `the screenshot was not saved: ${messageOf(cause)}` }),
  });

export type BrowserReadFailure = BadRequestError | ConflictError | InternalError;

/** Ask the windows showing a change to read one of its tabs, and wait for the first answer.
 * `announce` tells the pages there is a read to answer; `directory` is where the change keeps its
 * files now. */
export const readBrowserTab = (options: {
  readonly changeId: string;
  readonly directory: string;
  readonly tab: string;
  readonly kind: BrowserReadKind;
  readonly announce: () => void;
  readonly timeout?: Duration.Input;
}): Effect.Effect<BrowserReadResultDto, BrowserReadFailure> =>
  Effect.gen(function* () {
    const answer = yield* Deferred.make<BrowserReadReplyDto>();
    const read: BrowserPendingReadDto = { request: randomUUID(), tab: options.tab, kind: options.kind };
    const reads = waiting.get(options.changeId) ?? new Map<string, Waiting>();
    waiting.set(options.changeId, reads);
    const forget = Effect.sync(() => {
      reads.delete(read.request);
      if (reads.size === 0 && waiting.get(options.changeId) === reads) waiting.delete(options.changeId);
    });
    const reply = yield* Effect.gen(function* () {
      reads.set(read.request, { read, answer });
      options.announce();
      return yield* Deferred.await(answer).pipe(
        Effect.timeoutOption(options.timeout ?? BROWSER_READ_TIMEOUT),
      );
    }).pipe(Effect.ensuring(forget));
    if (Option.isNone(reply)) {
      return yield* new ConflictError({
        message:
          `no Corvi app window showed tab ${options.tab} in time: open this change in the Corvi app ` +
          "(a browser cannot read its tabs), then try again",
      });
    }
    const got = reply.value;
    if (got.kind === "refused") return yield* new BadRequestError({ message: got.reason });
    if (got.kind !== options.kind) {
      return yield* new InternalError({
        message: `asked for a ${options.kind}, the window sent a ${got.kind}`,
      });
    }
    if (got.kind === "text") return got;
    const path = yield* saveCapture(options.directory, options.tab, got.png);
    return { kind: "screenshot", url: got.url, path } as const;
  });
