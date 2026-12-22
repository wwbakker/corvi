/** The settings' harness defaults were `harnessDefaults` before they named profiles. A config that
 * already has the new key keeps it. */
import type { ConfigFile } from "@corvi/configuration/config";
import { isObject } from "./files.ts";
import type { Migration } from "./migration.ts";

export const harnessProfileDefaults: Migration = {
  id: "2026-12-22-harness-profile-defaults",
  run: (config) => {
    const { harnessDefaults, ...rest } = config as ConfigFile & { readonly harnessDefaults?: unknown };
    if (harnessDefaults === undefined) return config;
    if (rest.harnessProfileDefaults !== undefined) return rest;
    // Only what the setting can hold: any other value there would make the whole file unreadable.
    const named = isObject(harnessDefaults)
      ? Object.fromEntries(Object.entries(harnessDefaults).filter(([, key]) => typeof key === "string"))
      : {};
    return { ...rest, harnessProfileDefaults: named };
  },
};
