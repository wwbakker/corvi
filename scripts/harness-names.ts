/** The rule that only a harness's own integration, and the registry that lists them, name it.
 *
 * A harness is named by its id or its program, as its implementation declares them
 * (`integrations/<harness>/harness`). The rule reads the code of the application and capability
 * sources (`apps/*` and `packages/*`, `src/` only) and flags every string, template text, JSX text
 * or identifier that has one of those names as a word: identifiers and texts are split into words
 * at anything that is not a letter or a digit and at camelCase humps, case ignored, so
 * `piSessionRoots`, `OPENCODE_DB` and `"Claude Code"` all name one. Comments are prose and are not
 * read.
 *
 * Exempt: the server's registry (`HARNESS_REGISTRY`), the test support package (it isolates each
 * program's own state), and everything that is not an `apps/*` or `packages/*` workspace's `src/`:
 * `integrations/*` (each harness's program side and implementation), tests, `scripts/`, and the
 * Markdown, JSON and YAML files (built-in profiles, documentation). */
import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import * as ts from "typescript/ast";
import type { ParsedSources } from "./parse-sources.ts";

/** The one file in `apps/*` and `packages/*` that names every harness: the list of them. */
export const HARNESS_REGISTRY = ["apps", "server", "src", "harnesses", "registry.ts"].join("/");

/** Where a harness's implementation lives: `integrations/<harness>/harness/src`. */
const IMPLEMENTATION_SOURCES = (root: string): readonly string[] => {
  const integrations = join(root, "integrations");
  if (!existsSync(integrations)) return [];
  return readdirSync(integrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(integrations, entry.name, "harness", "src"))
    .filter((dir) => existsSync(dir));
};

const sourcesUnder = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourcesUnder(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });

/** Every source file of the harness implementations under `root`. */
export const harnessImplementationSources = (root: string): readonly string[] =>
  IMPLEMENTATION_SOURCES(root).flatMap(sourcesUnder);

/** The object a declaration states is a `HarnessImplementation` — `const x: HarnessImplementation =
 * {…}` or `const x = {…} satisfies HarnessImplementation` — or undefined. */
const implementationObject = (
  node: ts.VariableDeclaration,
  source: ts.SourceFile,
): ts.ObjectLiteralExpression | undefined => {
  const named = (type: ts.TypeNode | undefined): boolean =>
    type !== undefined &&
    ts.isTypeReferenceNode(type) &&
    type.typeName.getText(source) === "HarnessImplementation";
  const value = node.initializer;
  if (value === undefined) return undefined;
  if (named(node.type) && ts.isObjectLiteralExpression(value)) return value;
  if (ts.isSatisfiesExpression(value) && named(value.type) && ts.isObjectLiteralExpression(value.expression))
    return value.expression;
  return undefined;
};

/** The names the implementations declare: each `HarnessImplementation` constant's `id` and
 * `program` string, read from the sources of every `integrations/<harness>/harness`, so the check
 * needs nothing loaded. A checkout without one (a test fixture) declares none. */
export const declaredHarnessNames = (root: string, sourceOf: ParsedSources): ReadonlySet<string> => {
  const names = new Set<string>();
  for (const file of harnessImplementationSources(root)) {
    const source = sourceOf(file);
    const visit = (node: ts.Node): void => {
      const implementation = ts.isVariableDeclaration(node) ? implementationObject(node, source) : undefined;
      if (implementation !== undefined) {
        for (const property of implementation.properties) {
          if (
            ts.isPropertyAssignment(property) &&
            ts.isIdentifier(property.name) &&
            (property.name.text === "id" || property.name.text === "program") &&
            ts.isStringLiteral(property.initializer)
          )
            names.add(property.initializer.text.toLowerCase());
        }
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return names;
};

/** Workspaces whose sources may name a harness. */
const EXEMPT_WORKSPACES: ReadonlySet<string> = new Set(["packages/test-support"]);

/** The words of an identifier or a text: split at non-alphanumerics and camelCase humps, lowercased.
 * `PIImageProtocol` is `pi`, `image`, `protocol`; `api` is one word, not `pi`. */
export const wordsOf = (text: string): readonly string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());

/** Every place in one file's code that names one of `names`, as `line: word`. */
const harnessNamesIn = (source: ts.SourceFile, names: ReadonlySet<string>): readonly string[] => {
  const found: string[] = [];
  // A name of several words (`gemini-cli`) is found as those words in a row: `geminiCliPath`,
  // `"gemini-cli"`, `GEMINI_CLI`.
  const wanted = [...names]
    .map((name) => ({ name, words: wordsOf(name) }))
    .filter((one) => one.words.length > 0);
  const check = (node: ts.Node, value: string): void => {
    const words = wordsOf(value);
    const named = wanted.find(({ words: run }) =>
      words.some((_, at) => run.every((word, offset) => words[at + offset] === word)),
    )?.name;
    if (named === undefined) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push(`${line + 1}: ${named}`);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      // An import's module path is read too: a harness's package (`@corvi/pi-harness`) is its
      // integration, which only the registry imports.
      check(node, node.text);
    } else if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) check(node, node.text);
    else if (ts.isJsxText(node)) check(node, node.text);
    node.forEachChild(visit);
  };
  visit(source);
  return found;
};

/** The rule over a set of workspace sources: one problem per file and place that names a harness. */
export const harnessNameProblems = (
  root: string,
  workspaces: readonly { readonly dir: string; readonly sources: readonly string[] }[],
  names: ReadonlySet<string>,
  sourceOf: ParsedSources,
): readonly string[] => {
  const problems: string[] = [];
  for (const workspace of workspaces) {
    const dir = relative(root, workspace.dir).split(sep).join("/");
    if (!(dir.startsWith("apps/") || dir.startsWith("packages/")) || EXEMPT_WORKSPACES.has(dir)) continue;
    for (const file of workspace.sources) {
      const local = relative(root, file).split(sep).join("/");
      if (local === HARNESS_REGISTRY) continue;
      for (const place of harnessNamesIn(sourceOf(file), names))
        problems.push(
          `${local}:${place} names a harness; only its integration (integrations/<harness>/harness) and ${HARNESS_REGISTRY} may`,
        );
    }
  }
  return problems;
};
