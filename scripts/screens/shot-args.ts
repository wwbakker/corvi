/**
 * The command line of `bun run shot` (`scripts/screens/shot.ts`), read without a browser or an
 * instance: which catalog surfaces to capture, and what to click on the one surface before it is
 * captured.
 */

/** One run of `shot`, as its arguments say. */
export type ShotArgs = {
  /** Words that select surfaces: a surface is captured when its name contains one of them. Empty
   * means the whole catalog. */
  readonly words: readonly string[];
  /** Selectors to click, in order, after the surface's own setup. Only with one surface. */
  readonly clicks: readonly string[];
};

export const SHOT_USAGE =
  "usage: bun run shot [surface…] [--click <selector>]...\n" +
  "  surface: part of a catalog name (settings, feedback-orchestrator); several are a union\n" +
  "  --click: clicked in order after the surface's setup; needs exactly one surface\n" +
  "  CORVI_URL (default http://127.0.0.1:4000), CORVI_HEADED=1";

/** Read `argv` (the arguments after the script). A refusal is the reason, for the command to print
 * beside its usage: an unknown flag is refused rather than ignored, so a typo never becomes a quiet
 * walk of the whole catalog. */
export const parseShotArgs = (argv: readonly string[]): ShotArgs | { readonly error: string } => {
  const words: string[] = [];
  const clicks: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (!argument.startsWith("--")) {
      if (argument === "") return { error: "an empty surface word would select every surface" };
      words.push(argument);
      continue;
    }
    const [flag, inline] = argument.includes("=")
      ? [argument.slice(0, argument.indexOf("=")), argument.slice(argument.indexOf("=") + 1)]
      : [argument, undefined];
    if (flag !== "--click") return { error: `unknown flag ${flag}` };
    const value = inline ?? argv[++index];
    // A flag where a value belongs is a value left out (`--click --click x`), never a selector.
    if (value === undefined || value === "" || (inline === undefined && value.startsWith("--")))
      return { error: `${flag} needs a value` };
    clicks.push(value);
  }
  return { words, clicks };
};

/** The catalog names the words select, in catalog order, or the reason they cannot be used: a word
 * that selects nothing is refused (naming every surface), and clicks need exactly one surface,
 * because a selector means one page. */
export const selectSurfaces = (
  names: readonly string[],
  args: ShotArgs,
): { readonly selected: readonly string[] } | { readonly error: string } => {
  for (const word of args.words) {
    if (!names.some((name) => name.includes(word)))
      return { error: `no surface name contains "${word}": ${names.join(", ")}` };
  }
  const selected =
    args.words.length === 0
      ? [...names]
      : names.filter((name) => args.words.some((word) => name.includes(word)));
  if (args.clicks.length > 0 && selected.length !== 1) {
    // One word that is a whole name picks that surface among longer ones (`settings`, not
    // `settings-appearance`); several words never shrink to one, or a word would be dropped.
    const only = args.words.length === 1 ? args.words[0]! : undefined;
    if (only !== undefined && names.includes(only)) return { selected: [only] };
    return {
      error:
        `--click needs exactly one surface; ${args.words.length === 0 ? "none was named" : `${selected.length} match: ${selected.join(", ")}`}` +
        " — name it in full",
    };
  }
  return { selected };
};
