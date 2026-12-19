/** The rule that what a comment or a guide points at is there.
 *
 * Comments and guides point at code: a file next to them (`./registry.ts`), a folder
 * (`../client/`), or a package's entrypoint (`@corvi/agents/harnesses`). A move or a rename leaves
 * such a pointer behind without any compiler noticing, so this rule checks three kinds:
 *
 * - a backticked relative path in a comment of a workspace's sources (`src/`) names a file or a
 *   folder that exists, with or without its extension;
 * - a backticked `@corvi/<package>` or `@corvi/<package>/<entry>` in such a comment, in a
 *   workspace's own Markdown, in the repository's top-level Markdown or under `docs/` names a
 *   workspace, and an entry that workspace exports;
 * - a relative link in that Markdown names a file or a folder that exists, and its `#anchor` a heading
 *   of the Markdown file it names. A link shown as code is not one.
 *
 * Tests and `scripts/` are not read: their comments name fixtures and example paths. A pointer
 * written with a placeholder (`integrations/<harness>/harness`) is not either kind. */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

interface ReferencingWorkspace {
  readonly name: string;
  readonly dir: string;
  /** What the workspace exports, as the module names an import uses (`@corvi/x`, `@corvi/x/y`). */
  readonly exports: ReadonlySet<string>;
  readonly sources: readonly string[];
}

const RELATIVE = /`(\.\.?\/[A-Za-z0-9_.\-/]*)`/g;
// An entry may be camelCase (`@corvi/jira/jiraHttp`) or a file (`@corvi/ui-terminal/xterm.css`).
const ENTRYPOINT = /`(@corvi\/[a-z0-9-]+(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*)`/g;
/** An inline link or image: its target, without a title. */
const LINK = /\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g;
const FENCED = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|(?![\s\S]))/gm;
const CODE_SPAN = /(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\1(?!`)/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".md", ".json"];

const local = (root: string, file: string): string => relative(root, file).split(sep).join("/");

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

/** Every comment in a source, once, with where it starts: read from the parsed file, so a `//` in
 * a string, a template or JSX text is not one. */
const commentsOf = (
  file: string,
  text: string,
): readonly { readonly pos: number; readonly text: string }[] => {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const seen = new Map<number, string>();
  // Where JSX text is: trivia scanned from a neighbouring token runs into it, and it is not trivia.
  const jsxText: (readonly [number, number])[] = [];
  const collect = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) seen.set(range.pos, text.slice(range.pos, range.end));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      jsxText.push([node.getStart(source), node.getEnd()]);
      return;
    }
    collect(ts.getLeadingCommentRanges(text, node.getFullStart()));
    collect(ts.getTrailingCommentRanges(text, node.getEnd()));
    // Every child, tokens included: a comment before a closing `}` (at the end of a block, in an
    // empty one, or a JSX `{/* … */}`) is that token's.
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return [...seen]
    .filter(([pos]) => !jsxText.some(([start, end]) => pos >= start && pos < end))
    .map(([pos, comment]) => ({ pos, text: comment }));
};

const pathExists = (from: string, path: string): boolean => {
  const target = resolve(dirname(from), path);
  if (path.endsWith("/")) return existsSync(target) && statSync(target).isDirectory();
  return EXTENSIONS.some((extension) => existsSync(target + extension));
};

/** `text` with each match blanked, line for line, so an offset still names the same place. */
const blank = (text: string, pattern: RegExp): string =>
  text.replace(pattern, (match) => match.replace(/[^\n]/g, " "));

/** The anchors a Markdown file's headings get, as GitHub makes them: a repeated one is numbered. */
const anchorsOf = (text: string): ReadonlySet<string> => {
  const counts = new Map<string, number>();
  const anchors = new Set<string>();
  for (const [, heading] of blank(text, FENCED).matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm)) {
    const slug = heading!
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\- ]/gu, "")
      .replaceAll(" ", "-");
    const seen = counts.get(slug) ?? 0;
    counts.set(slug, seen + 1);
    anchors.add(seen === 0 ? slug : `${slug}-${seen}`);
  }
  return anchors;
};

/** A link's text with its escapes read; one that is not an escape (`50%.md`) stands for itself. */
const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const linkProblem = (file: string, target: string): string | undefined => {
  // A URL has a scheme; `/path` is a route of the app or the site, not a file here.
  if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) return undefined;
  const [path = "", anchor] = target.split("#", 2);
  const named = path === "" ? file : resolve(dirname(file), decoded(path));
  if (!existsSync(named)) return `the link \`${target}\` names no file`;
  if (anchor === undefined || !named.endsWith(".md")) return undefined;
  return anchorsOf(readFileSync(named, "utf8")).has(decoded(anchor))
    ? undefined
    : `the link \`${target}\` names no heading of ${path === "" ? "this file" : path}`;
};

const markdownUnder = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : markdownUnder(path);
      return entry.name.endsWith(".md") ? [path] : [];
    })
    .sort();

const topLevelMarkdown = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => join(dir, entry.name))
    .sort();

export const codeReferenceProblems = (
  root: string,
  workspaces: readonly ReferencingWorkspace[],
): readonly string[] => {
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));
  const entrypointProblem = (specifier: string): string | undefined => {
    const name = specifier.split("/").slice(0, 2).join("/");
    const workspace = byName.get(name);
    if (workspace === undefined) return `\`${specifier}\` names no workspace`;
    if (specifier === name) return undefined;
    const exported =
      workspace.exports.has(specifier) ||
      [...workspace.exports].some(
        (entry) => entry.endsWith("/*") && specifier.startsWith(entry.slice(0, -1)),
      );
    return exported ? undefined : `\`${specifier}\` is not an entry ${name} exports`;
  };

  const problems: string[] = [];
  /** The entrypoints `part` of `file` (whose whole text is `text`, `part` starting at `offset`)
   * names. */
  const entrypointsIn = (file: string, text: string, part: string, offset: number): void => {
    for (const match of part.matchAll(ENTRYPOINT)) {
      const problem = entrypointProblem(match[1]!);
      if (problem !== undefined)
        problems.push(`${local(root, file)}:${lineAt(text, offset + match.index)}: ${problem}`);
    }
  };
  const markdown = (file: string): void => {
    const text = readFileSync(file, "utf8");
    entrypointsIn(file, text, text, 0);
    for (const match of blank(blank(text, FENCED), CODE_SPAN).matchAll(LINK)) {
      const problem = linkProblem(file, match[1]!);
      if (problem !== undefined)
        problems.push(`${local(root, file)}:${lineAt(text, match.index)}: ${problem}`);
    }
  };

  for (const workspace of workspaces) {
    // In path order, so the report reads the same on every filesystem.
    for (const file of [...workspace.sources].sort()) {
      const text = readFileSync(file, "utf8");
      for (const comment of commentsOf(file, text)) {
        for (const match of comment.text.matchAll(RELATIVE)) {
          if (!pathExists(file, match[1]!))
            problems.push(
              `${local(root, file)}:${lineAt(text, comment.pos + match.index)}: \`${match[1]}\` names nothing next to it`,
            );
        }
        entrypointsIn(file, text, comment.text, comment.pos);
      }
    }
    topLevelMarkdown(workspace.dir).forEach(markdown);
  }
  const docs = join(root, "docs");
  [...topLevelMarkdown(root), ...(existsSync(docs) ? markdownUnder(docs) : [])].forEach(markdown);
  return problems;
};
