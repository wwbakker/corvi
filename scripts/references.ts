/**
 * What a guide or a comment points at is there: `bun run references`.
 *
 * A move or a rename leaves such a pointer behind and no compiler notices. In every Markdown file of the repository, and
 * in the comments of its code, this looks at:
 *
 * - a link in Markdown to a file, and its `#anchor` to a heading there;
 * - a path between backticks, from the file or from the root (`apps/api/shapes.json`), with or without its
 *   extension. A path with a placeholder in it (`integrations/<name>`, `*.md`) is not one;
 * - an entry of a package between backticks, such as `@corvi/test-support/wait`;
 * - a command in backticks or in a block of code: `bun run <script>`, and `bun <path>`.
 *
 * Tests are not read, since theirs are examples, and neither are the pages of `docs/principles`, whose map
 * `bun run principles` makes.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const slashed = (path: string): string => path.replaceAll("\\", "/");

const EXTENSIONS = ["", ".ts", ".md", ".json", ".blood"];
const TOP = "apps|assets|docs|integrations|packages|scripts|tests|\\.github";
const PATH = new RegExp(`\`((?:\\.\\.?|${TOP})/[A-Za-z0-9_.\\-/]*)(?::\\d+)?\``, "g");
const ENTRY = /`(@corvi\/[a-z0-9-]+(?:\/[A-Za-z0-9_\-/]+)?)`/g;
const COMMAND = /\bbun (run )?([A-Za-z0-9_.:\-/]+)/g;
/** A link or an image in Markdown: its target, without a title. */
const LINK = /\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g;
const FENCED = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|(?![\s\S]))/gm;
const SPAN = /(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\1(?!`)/g;

/** The text with all but its newlines blank where `pattern` is, or where it is not. */
const blank = (text: string): string => text.replace(/[^\n]/g, " ");
const without = (text: string, pattern: RegExp): string => text.replace(pattern, blank);
const only = (text: string, pattern: RegExp): string => {
  let from = 0;
  let out = "";
  for (const match of text.matchAll(pattern)) {
    out += blank(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return out + blank(text.slice(from));
};

/** The anchors of a page's headings, as GitHub makes them. */
export const anchorsOf = (text: string): ReadonlySet<string> => {
  const counts = new Map<string, number>();
  const anchors = new Set<string>();
  for (const [, heading] of without(text, FENCED).matchAll(
    /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm,
  )) {
    const slug = heading!
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\- ]/gu, "")
      .replaceAll(" ", "-");
    const before = counts.get(slug) ?? 0;
    counts.set(slug, before + 1);
    anchors.add(before === 0 ? slug : `${slug}-${before}`);
  }
  return anchors;
};

type Manifest = {
  readonly name?: string;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, unknown>>;
};
const manifestAt = (path: string): Manifest => JSON.parse(readFileSync(path, "utf8")) as Manifest;

/** Every pointer in `files` (paths from `root`) to what is not there, one line each. */
export const problemsIn = (root: string, files: readonly string[]): readonly string[] => {
  const scripts = manifestAt(join(root, "package.json")).scripts ?? {};
  const packages = new Map(
    files
      .filter((file) => file.endsWith("/package.json"))
      .map((file) => manifestAt(join(root, file)))
      .map(({ name = "", exports = {} }) => [name, exports]),
  );

  // Not what the disk has: a build leaves files there that a fresh checkout is without.
  const known = new Set(files.map(slashed));
  const folders = new Set(["."]);
  const above = (path: string): string => {
    const at = path.lastIndexOf("/");
    return at <= 0 ? "." : path.slice(0, at);
  };
  for (const raw of files) {
    let folder = above(slashed(raw));
    while (!folders.has(folder)) {
      folders.add(folder);
      folder = above(folder);
    }
  }
  const isThere = (path: string): boolean => {
    const named = slashed(relative(root, path)) || ".";
    if (folders.has(named)) return true;
    return !path.endsWith("/") && EXTENSIONS.some((extension) => known.has(named + extension));
  };
  const linkProblem = (file: string, target: string): string | undefined => {
    // One with a scheme is of the web, and `/path` is an address of the server.
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) return undefined;
    const [path = "", anchor] = target.split("#", 2);
    const named = slashed(
      path === "" ? file : relative(root, resolve(dirname(join(root, file)), decodeURIComponent(path))),
    );
    if (!isThere(named)) return `the link \`${target}\` names no file`;
    if (anchor === undefined || !named.endsWith(".md")) return undefined;
    return anchorsOf(readFileSync(named, "utf8")).has(anchor)
      ? undefined
      : `the link \`${target}\` names no heading there`;
  };
  const pathProblem = (file: string, path: string): string | undefined =>
    isThere(
      path.startsWith(".") && !path.startsWith(".github") ? resolve(dirname(file), path) : join(root, path),
    )
      ? undefined
      : `\`${path}\` is not there`;
  const entryProblem = (entry: string): string | undefined => {
    const name = entry.split("/", 2).join("/");
    const exported = packages.get(name);
    if (exported === undefined) return `\`${entry}\` names no package`;
    return entry === name || `.${entry.slice(name.length)}` in exported
      ? undefined
      : `${name} has no entry \`${entry}\``;
  };
  const commandProblem = (run: string | undefined, what: string): string | undefined => {
    if (run === undefined)
      return !/^(?:apps|packages|scripts|tests)\//.test(what) || isThere(join(root, what))
        ? undefined
        : `\`bun ${what}\` starts nothing`;
    return what in scripts || isThere(join(root, what)) ? undefined : `there is no \`bun run ${what}\``;
  };

  return files.flatMap((file) => {
    const isPage = file.endsWith(".md");
    // Its examples are of the reader's files, and not of this repository.
    const isManual = file.startsWith("docs/manual/");
    if (!isPage && !/\.(ts|blood|java|sh|yml)$/.test(file)) return [];
    if (/(^|\/)tests?\/.*\.ts$|_tests\.blood$/.test(file) || file.startsWith("docs/principles/")) return [];
    const path = join(root, file);
    const text = readFileSync(path, "utf8");
    // A comment is a line that starts as one, or what follows on a line of code.
    const said = isPage
      ? text
      : only(
          text,
          file.endsWith(".sh") || file.endsWith(".yml") ? /#.*$/gm : /(?:^|\s)(?:\/\/|\/\*|\*).*$/gm,
        );
    const code = isPage
      ? only(text, new RegExp(`${FENCED.source}|${SPAN.source}`.replaceAll("\\1", "[`~]+"), "gm"))
      : said;
    const found: (readonly [number, string | undefined])[] = [
      ...(isManual ? [] : [...said.matchAll(PATH)]).map(
        (it) => [it.index, pathProblem(path, it[1]!)] as const,
      ),
      ...[...said.matchAll(ENTRY)].map((it) => [it.index, entryProblem(it[1]!)] as const),
      ...[...code.matchAll(COMMAND)].map((it) => [it.index, commandProblem(it[1], it[2]!)] as const),
      ...(isPage
        ? [...without(without(text, FENCED), SPAN).matchAll(LINK)].map(
            (it) => [it.index, linkProblem(path, it[1]!)] as const,
          )
        : []),
    ];
    return found
      .filter((it): it is readonly [number, string] => it[1] !== undefined)
      .sort(([a], [b]) => a - b)
      .map(([at, problem]) => `${file}:${text.slice(0, at).split("\n").length}: ${problem}`);
  });
};

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
  });
  const files = listed.stdout
    .toString()
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
  const problems = problemsIn(root, files);
  for (const problem of problems) console.error(problem);
  console.log(
    problems.length === 0 ? "references: all there" : `references: ${problems.length} name nothing`,
  );
  process.exit(problems.length === 0 ? 0 : 1);
}
