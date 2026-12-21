import { link, rename, copyFile } from "node:fs/promises";
import { Effect } from "effect";
import { BadRequestError } from "@corvi/contracts/errors";
import {
  FileCopyBodySchema,
  FileCreateBodySchema,
  FileMoveBodySchema,
  FileSaveBodySchema,
  rootFromQuery,
  type FileRootRef,
} from "@corvi/contracts/files";
import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json } from "../capabilities/web.ts";
import type { Capabilities } from "../integrations/api/capabilities.ts";
import { capabilitiesLayer } from "../integrations/services.ts";
import { workspaceById } from "../workspace/server/index.ts";
import { movePath } from "./server/move.ts";
import { copyPath, createPath } from "./server/place.ts";
import { listAllFiles, listDirectory, readFileOf, saveFile } from "./server/read.ts";
import { assessDeletion, deletePath } from "./server/remove.ts";
import { afterConfigChange, skillsBeforeSave } from "../config-files/routes.ts";

/**
 * The file API: one set of operations over named roots (`@corvi/contracts/files`). A GET or a
 * DELETE names its root in the query (`root=checkout&change=…&repo=…`), a write in its body. Every
 * request runs as the workspace `?workspace=` names, so the git it runs inherits that workspace's
 * environment. A remote workspace's files are this same API on its own server, reached through the
 * gateway (`/remote/<source>/api/files/…`).
 */

const run = (req: Request, effect: Effect.Effect<Response, unknown, Capabilities>): Promise<Response> =>
  runRoute(
    effect.pipe(
      Effect.provide(
        capabilitiesLayer(workspaceById(new URL(req.url).searchParams.get("workspace") ?? undefined)),
      ),
    ),
  );

const queryRoot = (req: Request): Effect.Effect<FileRootRef, BadRequestError> => {
  const root = rootFromQuery(new URL(req.url).searchParams);
  return typeof root === "string"
    ? Effect.fail(new BadRequestError({ message: root }))
    : Effect.succeed(root);
};

const required = (req: Request, name: string): Effect.Effect<string, BadRequestError> => {
  const value = new URL(req.url).searchParams.get(name);
  return value ? Effect.succeed(value) : Effect.fail(new BadRequestError({ message: `${name} required` }));
};

export const filesRoutes = guard({
  // One directory of a root; `dir` is "" (the root) when absent.
  "/api/files/list": {
    GET: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const root = yield* queryRoot(req);
          return json(yield* listDirectory(root, new URL(req.url).searchParams.get("dir") ?? ""));
        }),
      ),
  },

  // Every file of a root, for quick open.
  "/api/files/all": {
    GET: (req) =>
      run(
        req,
        Effect.flatMap(queryRoot(req), (root) => Effect.map(listAllFiles(root), json)),
      ),
  },

  // One file: text with the revision a save is based on, an image, or what it is otherwise.
  "/api/files/read": {
    GET: (req) =>
      run(
        req,
        Effect.gen(function* () {
          return json(yield* readFileOf(yield* queryRoot(req), yield* required(req, "file")));
        }),
      ),
  },

  // Saving a text file, refused when it changed on disk since it was read.
  "/api/files/save": {
    PUT: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const body = yield* bodyAs(req, FileSaveBodySchema);
          const skillsBefore = yield* skillsBeforeSave(body.root, body.file);
          const saved = yield* saveFile(body.root, body);
          yield* afterConfigChange(body.root, [body.file], false, [], skillsBefore);
          return json(saved);
        }),
      ),
  },

  // Making a new file or folder; something already there is a conflict, never written over.
  "/api/files/create": {
    POST: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const body = yield* bodyAs(req, FileCreateBodySchema);
          const placed = yield* createPath(body.root, body);
          yield* afterConfigChange(body.root, [placed.file]);
          return json(placed);
        }),
      ),
  },

  // Renaming or moving, within a root or to another of the same change, never over something else;
  // as `git mv` on asking.
  "/api/files/move": {
    POST: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const body = yield* bodyAs(req, FileMoveBodySchema);
          const placed = yield* movePath(body.root, body, { link, rename, copyFile });
          if (body.toRoot === undefined) yield* afterConfigChange(body.root, [body.from, placed.file], true);
          else {
            yield* afterConfigChange(body.root, [body.from], true);
            yield* afterConfigChange(body.toRoot, [placed.file], true);
          }
          return json(placed);
        }),
      ),
  },

  // Copying a file or a folder, within a root or to another of the same change, never over
  // something else.
  "/api/files/copy": {
    POST: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const body = yield* bodyAs(req, FileCopyBodySchema);
          const placed = yield* copyPath(body.root, body);
          yield* afterConfigChange(body.toRoot ?? body.root, [placed.file], true);
          return json(placed);
        }),
      ),
  },

  // What deleting a file or folder would lose, and the revision the delete has to name.
  "/api/files/deletion": {
    GET: (req) =>
      run(
        req,
        Effect.gen(function* () {
          return json(yield* assessDeletion(yield* queryRoot(req), yield* required(req, "file")));
        }),
      ),
  },

  // Deleting it for good, refused when what would be lost is no longer what was assessed.
  "/api/files": {
    DELETE: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const root = yield* queryRoot(req);
          const file = yield* required(req, "file");
          yield* deletePath(root, { file, revision: yield* required(req, "revision") });
          yield* afterConfigChange(root, [file], true);
          return json({});
        }),
      ),
  },
});
