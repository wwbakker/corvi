/**
 * What a page does with an owner's terminals, whoever the owner is: a change's tab row and a
 * project's go through the same actions, socket, screen and answers. The routes add who the owner is,
 * where its terminals open, and when it may have none.
 */
import { Effect, Schema } from "effect";

import type { CommandFailure } from "@corvi/terminals/model";
import { WINDOW_TITLE_MAX } from "@corvi/contracts/terminal";
import { BadRequestError, InternalError, type CorviError } from "@corvi/contracts/errors";
import type { TerminalSession, TerminalSocket } from "@corvi/terminals/node/terminal-socket";

import { messageOf } from "../../capabilities/effect/support.ts";
import type { Server } from "../../capabilities/serve.ts";
import { json } from "../../capabilities/web.ts";
import type { TerminalOwner } from "./owner.ts";
import { paneScreen, screenLinesOf } from "./pane-screen.ts";
import type { PresentedWindow } from "./presenter.ts";
import { openSession } from "./window-session.ts";
import {
  closePane,
  closeWindow,
  focusPane,
  listWindows,
  moveWindow,
  newWindow,
  newWindowHere,
  NoTerminalWindowError,
  renameWindow,
  selectWindowById,
  splitPane,
  writeToPane,
  type EnvironmentPaneProvider,
} from "./windows.ts";

/** Where an owner's terminals open, and what a plain shell in them starts with. */
export type TerminalPlace = {
  readonly owner: TerminalOwner;
  /** The change's directory, or the project's folder. */
  readonly directory: string;
  /** The environment of its user harness profile, for a pane that opens as a shell. */
  readonly shell: Effect.Effect<
    { readonly env: Record<string, string>; readonly key: string },
    BadRequestError
  >;
};

/** A window action: what to do, with the ids and (for a drag) the positions it needs. */
export const WindowBody = Schema.Struct({
  action: Schema.String,
  from: Schema.optional(Schema.Number),
  to: Schema.optional(Schema.Number),
  direction: Schema.optional(Schema.Literals(["right", "down"])),
  window: Schema.optional(Schema.String),
  pane: Schema.optional(Schema.String),
  /** `current` (the active shell's), `change` (the owner's own), or a path. */
  directory: Schema.optional(Schema.String),
  /** A window's new name; an empty string clears it back to the default. */
  title: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(WINDOW_TITLE_MAX)))),
});

/** A pane's harness is resolved lazily, inside the window registry's lock, and a failure never
 * blocks the plain shell: the pane opens without the environment (today's behavior), logs the
 * error, and is told in the pane before anything else runs. */
const shellPane = (
  place: TerminalPlace,
): { readonly provider: EnvironmentPaneProvider; readonly warning: () => string | undefined } => {
  let warning: string | undefined;
  return {
    provider: async () => {
      const result = await Effect.runPromise(place.shell.pipe(Effect.result));
      if (result._tag === "Success") return { env: result.success.env, harness: result.success.key };
      warning = result.failure.message;
      console.error(warning);
      return { warning };
    },
    warning: () => warning,
  };
};

/** The owner's windows, in the order of its tab row. The registry is the source of truth for order and
 * labels; an unreadable backing is reported as a failure so the caller can keep its last known list
 * instead of reading it as an owner without windows. */
export const ownerWindows = (
  owner: TerminalOwner,
): Effect.Effect<readonly PresentedWindow[], InternalError> =>
  Effect.mapError(listWindows(owner), (failure) => new InternalError({ message: failure.message }));

/** Do one thing to the owner's windows, and answer them as they then are. */
export const actOnWindows = (
  place: TerminalPlace,
  body: typeof WindowBody.Type,
): Effect.Effect<readonly PresentedWindow[], BadRequestError | CommandFailure> =>
  Effect.gen(function* () {
    const { owner, directory: root } = place;
    const windowId = body.window;
    const refused = (failure: { readonly message: string }): BadRequestError =>
      new BadRequestError({ message: failure.message });
    // "New terminal here": where the active shell is now, or the owner's own directory when it has no
    // window yet.
    if (body.action === "new") {
      const pane = shellPane(place);
      const created =
        body.directory === undefined || body.directory === "current"
          ? yield* newWindowHere(owner, root, pane.provider)
          : body.directory === "change"
            ? yield* newWindow(owner, root, pane.provider)
            : yield* newWindow(owner, body.directory, pane.provider, root);
      const warning = pane.warning();
      if (warning !== undefined) yield* Effect.promise(() => writeToPane(created, warning));
    } else if (body.action === "select") {
      // A window is selected by its id, which is stable across a reorder; a position is not (an
      // activated window leads the row), so there is no index form to send. A window that is gone is
      // reported, not silently ignored.
      if (windowId === undefined) {
        return yield* new BadRequestError({ message: "select needs a window id" });
      }
      yield* Effect.mapError(selectWindowById(owner, windowId), refused);
    } else if (body.action === "move") {
      yield* moveWindow(owner, body.from ?? 0, body.to ?? 0);
    } else if (body.action === "rename") {
      if (windowId === undefined) {
        return yield* new BadRequestError({ message: "rename needs a window id" });
      }
      if (body.title === undefined) {
        return yield* new BadRequestError({
          message: "rename needs a title: send one, or an empty string to clear the name",
        });
      }
      yield* Effect.mapError(renameWindow(owner, windowId, body.title), refused);
    } else if (body.action === "split" && windowId !== undefined) {
      const pane = shellPane(place);
      const created = yield* splitPane(owner, windowId, body.direction ?? "right", pane.provider);
      const warning = pane.warning();
      if (warning !== undefined && created !== "") {
        yield* Effect.promise(() => writeToPane(created, warning));
      }
    } else if (body.action === "close") {
      if (windowId === undefined) {
        return yield* new BadRequestError({ message: "close needs a window id" });
      }
      yield* closeWindow(owner, windowId);
    } else if (body.action === "close-pane" && windowId !== undefined && body.pane !== undefined) {
      yield* closePane(owner, windowId, body.pane);
    } else if (body.action === "focus-pane" && windowId !== undefined && body.pane !== undefined) {
      yield* focusPane(owner, windowId, body.pane);
    } else {
      return yield* new BadRequestError({ message: `unknown window action: ${body.action}` });
    }
    return yield* listWindows(owner);
  });

/** What one pane shows, as text: `?window=` names a window (its focused pane), `?pane=` one pane of a
 * split window; neither means the active window. `?lines=` is how many rows above the screen to
 * include. A read: an open page keeps its terminal. */
export const ownerScreen = (req: Request, owner: TerminalOwner): Effect.Effect<Response, CorviError> =>
  Effect.gen(function* () {
    const lines = yield* screenLinesOf(req.url);
    const query = new URL(req.url).searchParams;
    const window = query.get("window");
    const pane = query.get("pane");
    if (window && pane) {
      return yield* new BadRequestError({ message: "name a window or a pane, not both" });
    }
    const target = pane ? { pane } : window ? { window } : "active";
    return json(yield* paneScreen(owner, target, lines));
  });

/** The owner's terminal socket: one WebSocket per connection, attached to a host session the owner
 * already has. The session is resolved before the upgrade, so a failure — the wrong runtime, no host, no
 * window — comes back as an HTTP answer the pane can show rather than a socket that opens and stays
 * silent. */
export const attachTerminal = async (
  req: Request,
  srv: Pick<Server, "upgrade">,
  owner: TerminalOwner,
): Promise<Response | undefined> => {
  const query = new URL(req.url).searchParams;
  // The page fits its terminal before connecting, so this is the size the shell was started at;
  // a missing or malformed pair falls back to the classic 80x24.
  const cols = Number(query.get("cols") ?? 80);
  const rows = Number(query.get("rows") ?? 24);
  // Which pane this socket is for: the page names a session id so it can attach to any pane,
  // not only the window's active one. Absent means the active window's active pane.
  const sessionId = query.get("session") ?? undefined;
  let session: TerminalSession;
  try {
    // Attaching never creates a window: one the owner does not have is a refusal, which the
    // pane shows like any other failure.
    session = await openSession(owner, { cols: cols || 80, rows: rows || 24 }, sessionId);
  } catch (e) {
    // An owner with no window is a state, not a fault, and it answers like a missing terminal. The
    // page asks for a socket URL only when a window exists, so a race — the last window going as the
    // pane mounts — is the one way here.
    if (e instanceof NoTerminalWindowError) return json({ error: e.message }, 404);
    // The client reads `{ error }` (packages/ui-corvi/src/app-root/api.ts); this is the one failure that never
    // becomes a typed taxonomy error, so it is shaped here.
    return json({ error: messageOf(e) }, 500);
  }
  const data: TerminalSocket = { session };
  // The session is resolved before the handshake, so a malformed one leaves `handleUpgrade`
  // without a callback: `onAbort` (fired when the raw socket closes first) is what kills it.
  const options = { data: data as never, onAbort: () => session.kill() } as never;
  if (srv.upgrade(req, options)) return undefined;
  session.kill(); // the upgrade never happened: nothing else will close the pty
  return new Response("upgrade failed", { status: 400 });
};
