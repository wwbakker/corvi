import { Effect } from "effect";
import { TerminalStatusSchema, type HostStatusDto } from "@corvi/contracts/api";
import { BadRequestError, InternalError } from "@corvi/contracts/errors";
import { projectWindowsKey } from "@corvi/contracts/projects";
import type { Change } from "@corvi/changes/record";
import { restartHostClient, terminalUnavailable } from "@corvi/terminals/node/host-connection";
import { changeDir, currentDirOf, readChange } from "../change/server/index.ts";
import { userHarnessProfileLaunch } from "../harnesses/server/index.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import { messageOf } from "../capabilities/effect/support.ts";
import { bodyAs, guard, json, withChange } from "../capabilities/web.ts";
import { allWindows, projectWindows, storeAttachment, terminalSocketPath } from "./server/index.ts";
import {
  actOnWindows,
  attachTerminal,
  ownerScreen,
  ownerWindows,
  WindowBody,
  type TerminalPlace,
} from "./server/owner-terminals.ts";
import { applyStatus } from "./server/status.ts";
import { hostStatus } from "./server/hostStatus.ts";
import { changeOwner } from "./server/owner.ts";

/** The change's directory, or undefined when it cannot have a terminal: it does not exist, or
 * it has moved to the archive. The check lives here, where the change is read. */
const terminalDir = (id: string): Promise<string | undefined> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const change = yield* readChange(id);
      return change && !change.completedAt ? changeDir(change) : undefined;
    }),
  );

/** The host's status and its restart, as effects: a promise's failure becomes the transport's own
 * shape here, so each route is one map. */
const hostStatusEffect = (): Effect.Effect<HostStatusDto, InternalError> =>
  Effect.tryPromise({
    try: () => hostStatus(),
    catch: (error) => new InternalError({ message: messageOf(error) }),
  });

const restartHostEffect = (): Effect.Effect<HostStatusDto, InternalError> =>
  Effect.tryPromise({
    try: async () => {
      await restartHostClient();
      return await hostStatus();
    },
    catch: (error) => new InternalError({ message: messageOf(error) }),
  });

/** Where a change's terminals open, and the environment its shells start with. */
const placeOf = (change: Change): TerminalPlace => ({
  owner: changeOwner(change.id),
  directory: changeDir(change),
  shell: userHarnessProfileLaunch(change),
});

export const terminalsRoutes = guard({
  // The terminal's socket (`attachTerminal`).
  "/api/changes/:id/terminal/socket": async (req, srv) => {
    const id = decodeURIComponent(req.params.id);
    // A change with no terminal to attach to — unknown, or completed — answers before a socket is
    // started. Which window, if any, is the registry's answer below.
    if (!(await terminalDir(id))) return new Response("no terminal for this change", { status: 404 });
    return attachTerminal(req, srv, changeOwner(id));
  },

  // Every change's terminals, in one call: the navigation column lists them all, and asking
  // per change would be a read per change every few seconds. The projects' are in it too, each under
  // its own key (`projectWindowsKey`).
  "/api/terminals": {
    // A failure is a failure, not an empty answer: the browser's window store keeps the last
    // known list and marks the source not fresh, which an empty 200 would hide. The plain
    // `CommandFailure` is classified as a server failure so the message survives the transport.
    GET: () =>
      runRoute(
        Effect.map(
          Effect.mapError(
            Effect.all([allWindows(), projectWindows()]),
            (failure) => new InternalError({ message: failure.message }),
          ),
          ([changes, projects]) =>
            json({
              ...changes,
              ...Object.fromEntries(
                projects.map((one) => [projectWindowsKey(one.workspace, one.project), one.windows]),
              ),
            }),
        ),
      ),
  },

  // The terminal host this server is talking to, and whether it is the one this server would have
  // started. A read-only question: the answer comes from the owner record, and nothing is started
  // or stopped to produce it. The page polls it, so the column can offer a restart instead of the
  // server taking one.
  "/api/terminals/host": {
    GET: () => runRoute(Effect.map(hostStatusEffect(), json)),
  },

  // Replace the host, because the user asked: this ends every pty the old host held, which is why
  // it is a POST with a caller and never a decision the server takes for itself. The answer is the
  // status after the restart, so the page needs no second read.
  "/api/terminals/host/restart": {
    POST: () => runRoute(Effect.map(restartHostEffect(), json)),
  },

  // The agent status for one host session, reported by the `corvi status` CLI (or a direct POST).
  // Identity is the pty environment's session id and incarnation; a stale incarnation, a dead
  // session or a malformed body is refused rather than stored.
  "/api/terminals/status": {
    POST: (req) =>
      runRoute(
        Effect.gen(function* () {
          const body = yield* bodyAs(req, TerminalStatusSchema);
          yield* Effect.tryPromise({
            try: () => applyStatus(body),
            catch: (error) =>
              new BadRequestError({ message: error instanceof Error ? error.message : String(error) }),
          });
          return json({ ok: true });
        }),
      ),
  },

  // The change's terminal: where its socket is, and whether the change may have one. The pane asks
  // for this when a window is opened; the connection attaches to that window's session.
  "/api/changes/:id/terminal": {
    GET: (req) =>
      withChange(req.params.id, (c) =>
        Effect.gen(function* () {
          if (c.completedAt) {
            return yield* new BadRequestError({
              message: "this change is completed: its terminal is gone",
            });
          }
          // The reason a terminal cannot start (its host is not built) is an answer to this
          // question, so the pane can say it instead of opening a socket that never comes up.
          const unavailable = terminalUnavailable();
          if (unavailable) return json({ error: unavailable }, 500);
          return json({ url: terminalSocketPath(c.id) });
        }),
      ),
  },

  "/api/changes/:id/terminal/screen": {
    GET: (req) => withChange(req.params.id, (c) => ownerScreen(req, changeOwner(c.id))),
  },

  // A file dropped or pasted into the change's terminal: the raw bytes, named by `?name=`, stored
  // on this machine — the one the ptys run on, which for a remote workspace is not the page's —
  // and answered with the path the page then pastes. A completed change has no terminal to paste
  // into, so it takes no attachments either.
  "/api/changes/:id/terminal/attachments": {
    POST: (req) =>
      withChange(req.params.id, (c) =>
        Effect.gen(function* () {
          if (c.completedAt) {
            return yield* new BadRequestError({
              message: "this change is completed: its terminal is gone",
            });
          }
          // Where the change is now, not where a new one would be created: a change that predates
          // a root override stays where it was made, and its files must travel with it.
          const directory = yield* currentDirOf(c.id);
          if (directory === null) {
            return yield* new BadRequestError({ message: "this change's directory is gone" });
          }
          const name = new URL(req.url).searchParams.get("name") ?? "";
          const path = yield* storeAttachment(directory, name, req.body);
          return json({ path });
        }),
      ),
  },

  // The change's windows, and what is done to them.
  "/api/changes/:id/terminal/windows": {
    GET: (req) => withChange(req.params.id, (c) => Effect.map(ownerWindows(changeOwner(c.id)), json)),
    POST: (req) =>
      withChange(req.params.id, (c) =>
        Effect.gen(function* () {
          return json(yield* actOnWindows(placeOf(c), yield* bodyAs(req, WindowBody)));
        }),
      ),
  },
});
