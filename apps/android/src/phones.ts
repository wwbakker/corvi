/** The phones `adb` sees. */

/** A phone on a USB cable, or an emulator. */
export type Phone = {
  readonly serial: string;
  readonly name: string;
  /** Whether it lets this computer install: its user is asked once. */
  readonly allowed: boolean;
};

/** Reads `adb devices -l`: a serial, a state, and `key:value` details. One that is `offline` is not there. */
export const phonesOf = (listed: string): readonly Phone[] =>
  listed
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .flatMap(([serial, state, ...details]) => {
      if (serial === undefined || (state !== "device" && state !== "unauthorized")) return [];
      const model = details.find((detail) => detail.startsWith("model:"))?.slice("model:".length);
      return [{ serial, name: model?.replaceAll("_", " ") ?? serial, allowed: state === "device" }];
    });

/** Why a phone refused the app, from what `adb install` printed; undefined when it names no reason. */
export const refusalOf = (printed: string): string | undefined => {
  const reason = /Failure \[(\w+)/.exec(printed)?.[1];
  return reason === "INSTALL_FAILED_UPDATE_INCOMPATIBLE"
    ? "another computer built the Corvi on this phone. Uninstall it there, and install again"
    : reason && `the phone refused it (${reason})`;
};
