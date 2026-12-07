/**
 * The command line of `bun run shot:fake` (`scripts/screens/shot-fake.ts`), read without a browser
 * or a page: what to open, what to click, what to capture and where to write it.
 */

/** One run of `shot:fake`, as its arguments say. */
export type ShotFakeArgs = {
  /** The UI path to open on the fake, such as `/changes/demo/dashboard`. */
  readonly route: string;
  /** Selectors to click, in order, each once it is visible. */
  readonly clicks: readonly string[];
  /** The element to capture; when left out, an open dialog, otherwise the viewport. */
  readonly element?: string;
  /** A `.json` path→body map, or a `.ts`/`.js` module whose default export is the fake's
   * overrides. */
  readonly answers?: string;
  readonly viewport?: { readonly width: number; readonly height: number };
  /** The image to write; when left out, `shots/fake/<slug>.png`. */
  readonly out?: string;
};

export const SHOT_FAKE_USAGE =
  "usage: bun run shot:fake <route> [--click <selector>]... [--element <selector>]\n" +
  "                         [--answers <file.json|file.ts>] [--viewport <W>x<H>] [--out <file.png>]";

const VALUED_FLAGS = new Set(["--click", "--element", "--answers", "--viewport", "--out"]);

/** Read `argv` (the arguments after the script). A refusal is the reason, for the command to print
 * beside its usage: an unknown flag is refused rather than ignored, so a typo never becomes a
 * quiet capture of something else. */
export const parseShotFakeArgs = (argv: readonly string[]): ShotFakeArgs | { readonly error: string } => {
  let route: string | undefined;
  const clicks: string[] = [];
  let element: string | undefined;
  let answers: string | undefined;
  let viewport: ShotFakeArgs["viewport"];
  let out: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument.startsWith("--")) {
      const [flag, inline] = argument.includes("=")
        ? [argument.slice(0, argument.indexOf("=")), argument.slice(argument.indexOf("=") + 1)]
        : [argument, undefined];
      if (!VALUED_FLAGS.has(flag)) return { error: `unknown flag ${flag}` };
      const value = inline ?? argv[++index];
      // A flag where a value belongs is a value left out (`--click --element x`), never a selector.
      if (value === undefined || value === "" || (inline === undefined && value.startsWith("--")))
        return { error: `${flag} needs a value` };
      if (flag === "--click") clicks.push(value);
      else if (flag === "--element") element = value;
      else if (flag === "--answers") answers = value;
      else if (flag === "--out") out = value;
      else {
        const size = /^(\d+)x(\d+)$/.exec(value);
        if (size === null || Number(size[1]) === 0 || Number(size[2]) === 0)
          return { error: `--viewport takes <width>x<height>, such as 1280x900, not ${value}` };
        viewport = { width: Number(size[1]), height: Number(size[2]) };
      }
    } else if (route === undefined) {
      route = argument;
    } else {
      return { error: `one route only; ${argument} is a second` };
    }
  }
  if (route === undefined) return { error: "a route is required, such as /changes/demo/dashboard" };
  if (!route.startsWith("/")) return { error: `the route is a UI path starting with /, not ${route}` };
  return {
    route,
    clicks,
    ...(element === undefined ? {} : { element }),
    ...(answers === undefined ? {} : { answers }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(out === undefined ? {} : { out }),
  };
};

/** The default image name: the route and the last click, as a file name. */
export const shotFakeSlug = (args: Pick<ShotFakeArgs, "route" | "clicks">): string => {
  const parts = [args.route, ...args.clicks.slice(-1)];
  const slug = parts
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "home" : slug;
};
