type Offerable = {
  readonly key: string;
  readonly enabled?: false;
  readonly unavailable?: string;
  readonly hidden?: true;
};

/** The harness profiles a selector offers: every one not turned off (`enabled: false`) whose
 * harness can run here (no `unavailable`) and that no workspace file hides, and any already selected whatever it says — a selection
 * keeps working after its profile is turned off, and the selector must still be able to show it
 * (marked with `offMark`). */
export const offeredHarnessProfiles = <T extends Offerable>(
  profiles: readonly T[],
  ...selected: readonly (string | null | undefined)[]
): T[] =>
  profiles.filter(
    (profile) =>
      (profile.enabled !== false && profile.unavailable === undefined && profile.hidden !== true) ||
      selected.includes(profile.key),
  );

/** What an option adds to its label for a profile that is turned off or hidden by the workspace's
 * copy, or whose harness cannot run here: then the reason, which says whether it is turned off or not installed. */
export const offMark = (profile: Omit<Offerable, "key">): string =>
  `${profile.enabled === false ? " (off)" : ""}${profile.hidden === true ? " (hidden by the workspace's copy)" : ""}${profile.unavailable === undefined ? "" : ` — ${profile.unavailable}`}`;
