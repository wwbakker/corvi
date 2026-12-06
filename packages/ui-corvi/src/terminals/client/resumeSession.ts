/** Which harness profile the new-terminal dialog resumes a session with. A session belongs to one
 * program, so only a profile of that program can resume it; the dialog keeps the user's choice
 * when it fits and otherwise picks one for them. Pure, so the choice is tested without a page. */

/** A harness profile as the dialog offers it: its key, the program it runs, and why it cannot be
 * chosen, if it cannot. */
export type OfferedHarnessProfile = {
  readonly key: string;
  readonly harness?: string;
  readonly problem?: string;
};

/** The dialog's harness selector value that resumes a session of `harness`: the current selection
 * when its program is that harness (`""` is the change default), else the change default when it
 * runs it, else that harness's built-in profile, else the first usable profile that runs it.
 * Undefined when no offered profile can. */
export const profileForSession = (input: {
  readonly harness: string;
  readonly selected: string;
  readonly userDefault: string;
  readonly profiles: readonly OfferedHarnessProfile[];
}): string | undefined => {
  const runs = (key: string): boolean =>
    input.profiles.some(
      (profile) => profile.key === key && profile.harness === input.harness && profile.problem === undefined,
    );
  const selected = input.selected === "" ? input.userDefault : input.selected;
  if (runs(selected)) return input.selected;
  if (runs(input.userDefault)) return "";
  const builtin = `builtin:${input.harness}`;
  if (runs(builtin)) return builtin;
  return input.profiles.find((profile) => profile.harness === input.harness && profile.problem === undefined)
    ?.key;
};

/** A session's line in the dialog: its title, or what stands in for one. */
export const sessionTitle = (session: { readonly title?: string }): string =>
  session.title?.trim() || "Untitled session";
