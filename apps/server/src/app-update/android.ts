/**
 * The Android app, built on this computer for its own phones: the update's step that builds it, what a
 * paired phone is offered, and the first install over USB.
 *
 * What the build needs and where it finds it is the build script's (`apps/android/src/build.ts`): this
 * module runs it and reads what it leaves in one directory outside the checkouts, so that a removed
 * worktree does not take the app along.
 */
import { existsSync } from "node:fs";
import { open, readFile, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Cause, Effect, Schema } from "effect";

import {
  ANDROID_APP_FILE,
  ANDROID_OFFER_FILE,
  BuiltAndroidAppSchema,
  ConnectedPhonesSchema,
  type AndroidAppDto,
  type AndroidAppOfferDto,
  type ConnectedPhoneDto,
  type InstallOnPhoneDto,
  type PhoneInstallDto,
  type PhonesDto,
} from "@corvi/contracts/android-app";
import { CliError, NotFoundError } from "@corvi/contracts/errors";
import { errorDetail, shSoft } from "../capabilities/effect/support.ts";
import { shOrThrow } from "../capabilities/shell.ts";
import { cliJson } from "@corvi/shell/cli";
import { listDevices } from "../devices/server/index.ts";
import { canonical } from "./places.ts";
import { SERVER_STARTED_AT, closeGuarded, releaseGuard, takeGuard, type UpdateBusy } from "./run-guard.ts";

/** Which checkout this server runs, whether it is the installed app's, and where the build leaves the
 * Android app. */
export type AndroidAppOptions = {
  readonly root: string;
  readonly app: boolean;
  readonly androidDir: string;
};

/** There is no such phone to install on; `reason` is what the dialog shows. */
export class PhoneUnavailable extends Schema.TaggedError<PhoneUnavailable>()("PhoneUnavailable", {
  reason: Schema.String,
}) {}

const SCRIPT = "apps/android/src/build.ts";

/** A first build fetches Blood's packages; a hanging one still has to end with a message. */
const BUILD_LIMITS = { timeoutSeconds: 10 * 60 } as const;

/** A compiler can say a lot; the dialog has room for how it starts. */
const REASON_LENGTH = 500;

/** Run the build script. A failure is what the script said, without the command, which is not the user's. */
const runScript = (checkout: string, ...args: readonly string[]): Effect.Effect<string, CliError> =>
  shOrThrow(["bun", SCRIPT, ...args], checkout, BUILD_LIMITS).pipe(
    Effect.mapError(({ tool, command, stderr, exitCode, message }) => {
      const said = stderr.trim() || message;
      const reason = said.length <= REASON_LENGTH ? said : `${said.slice(0, REASON_LENGTH)}…`;
      return new CliError({ tool, command, stderr, exitCode, message: reason });
    }),
  );

/** Whether this computer can build the app of that checkout. */
export const canBuildAndroidApp = (checkout: string): Effect.Effect<boolean> =>
  existsSync(join(checkout, SCRIPT))
    ? Effect.map(shSoft(["bun", SCRIPT, "--check"], checkout), ({ code }) => code === 0)
    : Effect.succeed(false);

/** Whether an update builds the app too: only for a phone that could take it. A device does not say what
 * it is, and a computer that can build the app has the tools for no other reason, so any device counts. */
export const wantsAndroidApp = (checkout: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const devices = yield* listDevices();
    if (!devices.some((device) => device.revokedAt === undefined)) return false;
    return yield* canBuildAndroidApp(checkout);
  });

/** Build the app of a checkout, and leave it where phones are offered it once this server runs that
 * checkout. After a failure nothing is offered: what is there is not that checkout's app. */
export const buildAndroidApp = (directory: string, checkout: string): Effect.Effect<void, CliError> =>
  runScript(checkout, "--offer", directory).pipe(
    Effect.onError(() => withdrawAndroidApp(directory)),
    Effect.asVoid,
  );

/** Offer nothing, until an app is built again. */
export const withdrawAndroidApp = (directory: string): Effect.Effect<void> =>
  Effect.promise(() => rm(join(directory, ANDROID_OFFER_FILE), { force: true }).catch(() => undefined));

/**
 * The app a phone is offered: the one built from the checkout this server runs, before it started. An
 * update builds the next version's app while this server still runs the old code; the phone gets it after
 * the restart.
 */
const offered = ({ root, androidDir }: AndroidAppOptions): Effect.Effect<AndroidAppDto | undefined> =>
  Effect.gen(function* () {
    const text = yield* Effect.promise(() =>
      readFile(join(androidDir, ANDROID_OFFER_FILE), "utf8").catch(() => undefined),
    );
    if (text === undefined) return undefined;
    const built = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(BuiltAndroidAppSchema))(text).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (built === undefined || !(Date.parse(built.builtAt) < SERVER_STARTED_AT)) return undefined;
    if ((yield* canonical(built.root)) !== (yield* canonical(root))) return undefined;
    return { id: built.id, sha256: built.sha256, size: built.size };
  });

export const androidAppOffer = (options: AndroidAppOptions): Effect.Effect<AndroidAppOfferDto> =>
  Effect.map(offered(options), (offer) => ({ offer: offer ?? null }));

/** The offered app itself. The file is opened before the answer starts, so a build that puts another in
 * its place does not mix the two. */
export const androidAppFile = (
  options: AndroidAppOptions,
): Effect.Effect<{ readonly body: ReadableStream; readonly size: number }, NotFoundError> =>
  Effect.gen(function* () {
    const none = new NotFoundError({ message: "there is no Android app for this version of Corvi" });
    if ((yield* offered(options)) === undefined) return yield* none;
    const file: FileHandle = yield* Effect.tryPromise({
      try: () => open(join(options.androidDir, ANDROID_APP_FILE)),
      catch: () => none,
    });
    const { size } = yield* Effect.tryPromise({ try: () => file.stat(), catch: () => none }).pipe(
      Effect.onError(() => Effect.promise(() => file.close().catch(() => undefined))),
    );
    return { body: Readable.toWeb(file.createReadStream()) as unknown as ReadableStream, size };
  });

/** The last install over USB. In memory: one that is cut off by a restart is simply done again. */
let phoneInstall: PhoneInstallDto | undefined;

const connectedPhones = (root: string): Effect.Effect<readonly ConnectedPhoneDto[]> =>
  Effect.flatMap(shSoft(["bun", SCRIPT, "--phones"], root), ({ stdout }) =>
    cliJson(ConnectedPhonesSchema, [])(stdout),
  );

/** The phones on this computer's cables, for the update dialog. */
export const phones = ({ root, app }: AndroidAppOptions): Effect.Effect<PhonesDto> =>
  Effect.gen(function* () {
    const available = app && (yield* canBuildAndroidApp(root));
    return {
      available,
      phones: available ? yield* connectedPhones(root) : [],
      install: phoneInstall ?? null,
    };
  });

/** Build the app when it is not there yet, and install it on a connected phone. Answers when the work has
 * started; `phones` tells how it goes. */
export const installOnPhone = (
  options: AndroidAppOptions,
  { serial }: InstallOnPhoneDto,
): Effect.Effect<PhoneInstallDto, UpdateBusy | PhoneUnavailable> =>
  Effect.gen(function* () {
    const token = yield* takeGuard();
    const open = Effect.gen(function* () {
      const found = yield* phones(options);
      if (!found.available)
        return yield* new PhoneUnavailable({ reason: "this computer cannot build the Android app" });
      const phone = found.phones.find((connected) => connected.serial === serial);
      if (phone === undefined) return yield* new PhoneUnavailable({ reason: "the phone is not connected" });
      if (!phone.allowed)
        return yield* new PhoneUnavailable({ reason: "allow USB debugging on the phone first" });
    });
    yield* open.pipe(Effect.onError(() => releaseGuard(token)));
    const started: PhoneInstallDto = { serial, state: "building" };
    phoneInstall = started;
    const work = Effect.gen(function* () {
      yield* buildAndroidApp(options.androidDir, options.root);
      phoneInstall = { serial, state: "installing" };
      const apk = join(options.androidDir, ANDROID_APP_FILE);
      yield* runScript(options.root, "--install", "--built", apk, "--serial", serial);
    });
    yield* Effect.forkDetach(
      Effect.exit(work).pipe(
        Effect.flatMap((outcome) =>
          closeGuarded(
            token,
            Effect.sync(() => {
              phoneInstall =
                outcome._tag === "Success"
                  ? { serial, state: "done" }
                  : {
                      serial,
                      state: "failed",
                      reason: errorDetail(Cause.squash(outcome.cause), "the install failed"),
                    };
            }),
          ),
        ),
        Effect.ensuring(releaseGuard(token)),
      ),
    );
    return started;
  });
