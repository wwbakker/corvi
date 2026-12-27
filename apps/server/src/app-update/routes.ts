/**
 * The app-update routes: a transport adapter over apps/server/src/app-update/update.ts.
 *
 * Decode nothing (the requests carry no bodies), invoke the application operation, map its
 * refusals to the transport taxonomy, encode the status. `GET` is the cheap read a page polls;
 * `POST /api/app/update` starts the update and answers at once — 202 while it runs in the
 * background, 200 when there was nothing to do — and the journal is where a page watches it;
 * `POST /api/app/update/check` runs one check now rather than waiting for the schedule.
 */
import { Effect } from "effect";

import { InstallOnPhoneSchema } from "@corvi/contracts/android-app";
import { InstallWorktreeRequestSchema } from "@corvi/contracts/api";
import { BadRequestError, ConflictError, type CorviError } from "@corvi/contracts/errors";
import { layer as repositoriesLayer } from "@corvi/repositories/node";
import type { Repositories } from "@corvi/repositories";
import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json } from "../capabilities/web.ts";
import { asCorviError as asCorviErrorBase } from "../capabilities/effect/http.ts";
import {
  startUpdate,
  startWorktreeInstall,
  updateStatus,
  checkUpdate,
  UpdateRefused,
  type AppUpdateOptions,
  type UpdateStart,
} from "./update.ts";
import {
  PhoneUnavailable,
  androidAppFile,
  androidAppOffer,
  installOnPhone,
  phones,
  type AndroidAppOptions,
} from "./android.ts";
import { UpdateBusy } from "./run-guard.ts";

/** The one place an app-update refusal becomes an HTTP status: nothing to update is the caller's
 * business (400 with the reason the dialog shows), and a run already going is a conflict. */
const asCorviError = (error: unknown): CorviError => {
  if (error instanceof UpdateRefused || error instanceof PhoneUnavailable)
    return new BadRequestError({ message: error.reason });
  if (error instanceof UpdateBusy) return new ConflictError({ message: error.reason });
  return asCorviErrorBase(error);
};

const respond = <A, E>(
  effect: Effect.Effect<A, E, Repositories>,
  encode: (value: A) => Response,
): Promise<Response> =>
  runRoute(effect.pipe(Effect.mapError(asCorviError), Effect.map(encode), Effect.provide(repositoriesLayer)));

const encodeStart = (start: UpdateStart): Response =>
  json(start.status, start._tag === "Started" ? 202 : 200);

export const appUpdateRoutes = (options: AppUpdateOptions): ReturnType<typeof guard> =>
  guard({
    "/api/app/update": {
      GET: () => respond(updateStatus(options), json),
      POST: () => respond(startUpdate(options), encodeStart),
    },
    "/api/app/update/check": {
      POST: () => respond(checkUpdate(options), json),
    },
    "/api/app/update/install": {
      POST: (req: Request) =>
        respond(
          Effect.flatMap(bodyAs(req, InstallWorktreeRequestSchema), (body) =>
            startWorktreeInstall(options, body),
          ),
          (status) => json(status, 202),
        ),
    },
  });

/** The Android app: what a paired phone updates itself with, and the first install over USB. A phone
 * reaches these through the external listener, which asks for its device token. */
export const androidAppRoutes = (options: AndroidAppOptions): ReturnType<typeof guard> =>
  guard({
    "/api/android-app": {
      GET: () => respond(androidAppOffer(options), json),
    },
    "/api/android-app/file": {
      GET: () =>
        respond(
          androidAppFile(options),
          ({ body, size }) =>
            new Response(body, {
              headers: {
                "content-type": "application/vnd.android.package-archive",
                "content-length": String(size),
                "cache-control": "no-store",
              },
            }),
        ),
    },
    "/api/android-app/phones": {
      GET: () => respond(phones(options), json),
    },
    "/api/android-app/install": {
      POST: (req: Request) =>
        respond(
          Effect.flatMap(bodyAs(req, InstallOnPhoneSchema), (body) => installOnPhone(options, body)),
          (install) => json(install, 202),
        ),
    },
  });
