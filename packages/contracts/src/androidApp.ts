/** The Android app as this computer builds it: what a paired phone is offered, and the first install over
 * USB. */
import { Schema } from "effect";

/** An app a phone can install. */
export const AndroidAppSchema = Schema.Struct({
  /** What it was built from, as a hash. The installed app knows its own: another one is an update, also
   * when it is older. */
  id: Schema.String,
  sha256: Schema.String,
  /** In bytes. */
  size: Schema.Number,
});
export type AndroidAppDto = typeof AndroidAppSchema.Type;

/** `GET /api/android-app`: null when there is none that belongs to the running server. */
export const AndroidAppOfferSchema = Schema.Struct({ offer: Schema.NullOr(AndroidAppSchema) });
export type AndroidAppOfferDto = typeof AndroidAppOfferSchema.Type;

/** The file the build leaves beside the app (`apps/android/src/build.ts --offer`). */
export const BuiltAndroidAppSchema = Schema.fieldsAssign({
  /** The checkout it was built from. */
  root: Schema.String,
  builtAt: Schema.String,
})(AndroidAppSchema);
export type BuiltAndroidApp = typeof BuiltAndroidAppSchema.Type;

/** The names of the two files, in the directory given to `--offer`. */
export const ANDROID_APP_FILE = "corvi.apk";
export const ANDROID_OFFER_FILE = "offer.json";

/** A phone on a USB cable, or an emulator. */
export const ConnectedPhoneSchema = Schema.Struct({
  serial: Schema.String,
  name: Schema.String,
  /** Whether it lets this computer install: its user is asked once. */
  allowed: Schema.Boolean,
});
export type ConnectedPhoneDto = typeof ConnectedPhoneSchema.Type;

export const ConnectedPhonesSchema = Schema.Array(ConnectedPhoneSchema);

/** An install over USB, since the server started. */
export const PhoneInstallSchema = Schema.Struct({
  serial: Schema.String,
  state: Schema.Literals(["building", "installing", "done", "failed"]),
  /** Why it failed. */
  reason: Schema.optional(Schema.String),
});
export type PhoneInstallDto = typeof PhoneInstallSchema.Type;

/** `GET /api/android-app/phones`. */
export const PhonesSchema = Schema.Struct({
  /** Whether this computer can build the app at all. Without it there is nothing to show. */
  available: Schema.Boolean,
  phones: ConnectedPhonesSchema,
  install: Schema.NullOr(PhoneInstallSchema),
});
export type PhonesDto = typeof PhonesSchema.Type;

/** `POST /api/android-app/install`. */
export const InstallOnPhoneSchema = Schema.Struct({ serial: Schema.String });
export type InstallOnPhoneDto = typeof InstallOnPhoneSchema.Type;
