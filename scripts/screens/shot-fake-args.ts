/**
 * The command line of `bun run shot:fake` (`scripts/screens/shot-fake.ts`), read without a browser
 * or a page: what to open, what to click, what to capture and where to write it.
 */
import { THEMES, type ThemeId } from "../../packages/ui-corvi/src/domain/theme.ts";
import { stepSelector, type ClickStep } from "./click-through.ts";

/** One run of `shot:fake`, as its arguments say. */
export type ShotFakeArgs = {
  /** The UI path to open on the fake, such as `/changes/demo/dashboard`. */
  readonly route: string;
  /** Steps into the state, in order, each once its selector is visible: `--click`, `--context`
   * (right-click) and `--check` as given. */
  readonly clicks: readonly ClickStep[];
  /** Selectors to wait for after the clicks, each until it is visible: the state the picture is
   * of (a listing landed, not its "loading…"). */
  readonly waits?: readonly string[];
  /** The element to capture; when left out, an open dialog, otherwise the viewport. */
  readonly element?: string;
  /** A `.json` path→body map, or a `.ts`/`.js` module whose default export is the fake's
   * overrides. */
  readonly answers?: string;
  /** The theme the device has chosen; when left out, the default one. */
  readonly theme?: ThemeId;
  readonly viewport?: { readonly width: number; readonly height: number };
  /** The image to write; when left out, `shots/fake/<slug>.png`. */
  readonly out?: string;
};

export const SHOT_FAKE_USAGE =
  "usage: bun run shot:fake <route> [--click|--context|--check <selector>]... [--wait <selector>]...\n" +
  "                         [--element <selector>]\n" +
  "                         [--answers <file.json|file.ts>] [--theme <id>] [--viewport <W>x<H>]\n" +
  "                         [--out <file.png>]";

const VALUED_FLAGS = new Set([
  "--click",
  "--context",
  "--check",
  "--wait",
  "--element",
  "--answers",
  "--theme",
  "--viewport",
  "--out",
]);

/** Read `argv` (the arguments after the script). A refusal is the reason, for the command to print
 * beside its usage: an unknown flag is refused rather than ignored, so a typo never becomes a
 * quiet capture of something else. */
export const parseShotFakeArgs = (argv: readonly string[]): ShotFakeArgs | { readonly error: string } => {
  let route: string | undefined;
  const clicks: ClickStep[] = [];
  const waits: string[] = [];
  let element: string | undefined;
  let answers: string | undefined;
  let theme: ThemeId | undefined;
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
      else if (flag === "--context") clicks.push({ selector: value, action: "context" });
      else if (flag === "--check") clicks.push({ selector: value, action: "check" });
      else if (flag === "--wait") waits.push(value);
      else if (flag === "--element") element = value;
      else if (flag === "--answers") answers = value;
      else if (flag === "--out") out = value;
      else if (flag === "--theme") {
        theme = THEMES.find((known) => known.id === value)?.id;
        if (theme === undefined)
          return { error: `--theme takes ${THEMES.map((known) => known.id).join(", ")}, not ${value}` };
      } else {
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
    ...(waits.length === 0 ? {} : { waits }),
    ...(element === undefined ? {} : { element }),
    ...(answers === undefined ? {} : { answers }),
    ...(theme === undefined ? {} : { theme }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(out === undefined ? {} : { out }),
  };
};

/** The default image name: the route, the last click and the theme asked for, as a file name. */
export const shotFakeSlug = (args: Pick<ShotFakeArgs, "route" | "clicks" | "theme">): string => {
  const parts = [
    args.route,
    ...args.clicks.slice(-1).map(stepSelector),
    ...(args.theme === undefined ? [] : [args.theme]),
  ];
  const slug = parts
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "home" : slug;
};
