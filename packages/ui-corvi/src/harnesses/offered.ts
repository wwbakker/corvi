/** The harness profiles a selector offers: every one not turned off (`enabled: false`), and any
 * already selected whatever it says — a selection keeps working after its profile is turned off,
 * and the selector must still be able to show it (marked with `offMark`). */
export const offeredHarnessProfiles = <T extends { readonly key: string; readonly enabled?: false }>(
  profiles: readonly T[],
  ...selected: readonly (string | null | undefined)[]
): T[] => profiles.filter((profile) => profile.enabled !== false || selected.includes(profile.key));

/** What an option adds to its label for a profile that is turned off. */
export const offMark = (profile: { readonly enabled?: false }): string =>
  profile.enabled === false ? " (off)" : "";
