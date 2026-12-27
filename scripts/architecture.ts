/** Checked workspace dependency graph.
 *
 * The allowed graph lives in `architecture.json` at the root of the tree being checked; a fixture
 * root may carry its own. This checks configured edges, rules without packages, declared
 * dependencies, deep imports, relative escapes, external imports, and cycles. Type-only and
 * dynamic imports count.
 *
 * It also checks the **runtime edges**: one workspace reaching another by path rather than by
 * import — starting its process, serving its build, reading its files. Every such reference in a
 * workspace's sources or tests must be declared under the rule's `runtime` (target → how), and
 * every declared runtime edge must still have a reference in its sources, so the graph
 * `bun run graph` draws cannot drift. Runtime edges may form cycles (two processes that start each
 * other); only the import graph must be acyclic. A test's fixture that mimics a checkout under a
 * temp directory (`join(tmp, "integrations", "x")`) reaches nothing and is not read, nor is a string
 * it passes to the code under test or to `expect`.
 *
 * `--affected` does not follow runtime edges. A test may still name a path its own sources produce
 * (`apps/cli-and-mcp/bin` on a PATH the server builds); a test that *runs* what lies there exercises
 * the assembled application and belongs in an integration workspace (`"integration": true`), whose
 * devDependencies select it. The difference is what the test does with the path, which this check
 * cannot read: review holds that line.
 *
 * `bun run boundaries` checks this repository; `checkArchitecture(root)` returns violations so
 * tests can exercise negative fixtures.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as ts from "typescript/ast";
import { findWorkspaceDirs, isProse } from "./graph.ts";
import { codeReferenceProblems } from "./code-references.ts";
import { declaredHarnessNames, harnessImplementationSources, harnessNameProblems } from "./harness-names.ts";
import { type ParsedSources, parseSources } from "./parse-sources.ts";

interface GraphRule {
  readonly dependsOn: readonly string[];
  readonly external?: readonly string[];
  /** An application may import Node built-ins anywhere: it hosts the process and the native
   * capabilities. Extracted packages keep OS implementations behind their owner's node adapter
   * (`src/node/`), and the browser application stays browser-only. */
  readonly node?: boolean;
  /** A browser package (`packages/ui-*`) runs only in the page: no Node built-in anywhere in its
   * sources, not even under `src/node/`, and no other workspace's Node entrypoint (an export
   * under `/node`). */
  readonly browser?: boolean;
  /** Workspaces this one reaches by path rather than by import, each with how. */
  readonly runtime?: Readonly<Record<string, string>>;
  /** An integration-test workspace: no sources, and every file in its directory is a test. Its
   * tests exercise the assembled application, so they may import by relative path the files of
   * any workspace they declare, and the repository's own files outside every workspace
   * (`scripts/`, `oxlint.config.ts`). Prose is the exception. They may also reach a declared
   * workspace by path without a runtime edge. Its declarations are what `--affected` selects it
   * by, and a change outside every workspace selects everything, except prose, which selects
   * nothing. */
  readonly integration?: boolean;
}

interface ArchitectureConfig {
  readonly packages: Readonly<Record<string, GraphRule>>;
}

interface WorkspacePackage {
  readonly name: string;
  readonly dir: string;
  readonly dependencies: ReadonlySet<string>;
  /** Available to the workspace's own tests, beside its dependencies. */
  readonly devDependencies: ReadonlySet<string>;
  readonly exports: ReadonlySet<string>;
  readonly sources: readonly string[];
  readonly tests: readonly string[];
}

interface ImportedModule {
  readonly specifier: string;
  readonly line: number;
}

const builtins: ReadonlySet<string> = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

const collectSources = (dir: string, folder = "src"): readonly string[] => {
  const src = join(dir, folder);
  if (!existsSync(src)) return [];
  const files: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) files.push(path);
    }
  };
  walk(src);
  return files;
};
const readPackage = (dir: string): WorkspacePackage => {
  const manifest = readJson<{
    readonly name?: string;
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly peerDependencies?: Readonly<Record<string, string>>;
    readonly optionalDependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
    readonly exports?: Readonly<Record<string, unknown>>;
  }>(join(dir, "package.json"));
  if (!manifest.name) throw new Error(`${join(dir, "package.json")} has no name`);
  return {
    name: manifest.name,
    dir,
    dependencies: new Set([
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
      ...Object.keys(manifest.optionalDependencies ?? {}),
    ]),
    devDependencies: new Set(Object.keys(manifest.devDependencies ?? {})),
    exports: new Set(
      Object.keys(manifest.exports ?? {}).map((key) =>
        key === "." ? manifest.name! : `${manifest.name}/${key.replace(/^\.\//, "")}`,
      ),
    ),
    sources: collectSources(dir),
    tests: collectSources(dir, "test"),
  };
};

const collectImports = (sourceFile: ts.SourceFile): readonly ImportedModule[] => {
  const imports: ImportedModule[] = [];
  const add = (node: ts.Node, specifier: string): void => {
    imports.push({
      specifier,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    });
  };
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      add(node, node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      add(node, node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0
    ) {
      const argument = node.arguments[0]!;
      if (ts.isStringLiteral(argument)) add(node, argument.text);
    } else if (
      // `import.meta.resolve("@corvi/x/y")` resolves a module the way an import does.
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isMetaProperty(node.expression.expression) &&
      node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      node.expression.name.text === "resolve" &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      add(node, (node.arguments[0] as ts.StringLiteral).text);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return imports;
};

/** A workspace directory named inside a string: `apps/server/src/server.ts`, `$ROOT/apps/x/bin`. */
const WORKSPACE_PATH =
  /(?:^|[^A-Za-z0-9_.-])((apps|packages|integrations|tests)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)/g;

/** The workspace a path lies in: the deepest one, so a workspace nested in another's directory
 * owns its own files (as `workspaceOf` in scripts/graph.ts decides for `--affected`). */
const ownerOf = (path: string, packages: readonly WorkspacePackage[]): WorkspacePackage | undefined =>
  packages
    .filter((pkg) => isInside(path, pkg.dir))
    .reduce<WorkspacePackage | undefined>(
      (deepest, pkg) => (deepest === undefined || pkg.dir.length > deepest.dir.length ? pkg : deepest),
      undefined,
    );

const literalText = (node: ts.Node): string | undefined =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : ts.isTemplateExpression(node)
      ? node.head.text
      : undefined;

const isImportMetaPath = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) &&
  ts.isMetaProperty(node.expression) &&
  node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
  ["dir", "dirname", "url"].includes(node.name.text);

const PATH_CALLS: ReadonlySet<string> = new Set(["join", "resolve"]);

const isProcessCwd = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "process" &&
  node.expression.name.text === "cwd";

const bindsName = (binding: ts.BindingName, name: string): boolean =>
  ts.isIdentifier(binding)
    ? binding.text === name
    : binding.elements.some((element) => element.name !== undefined && bindsName(element.name, name));

const declaresIn = (list: ts.VariableDeclarationList, name: string): ts.VariableDeclaration | undefined =>
  list.declarations.find((declaration) => bindsName(declaration.name, name));

/** The declaration a name refers to where it is used: the nearest enclosing scope that binds it (a
 * parameter, a variable, a function, a catch or loop variable), or nothing for an import or a
 * global. */
const declarationOf = (name: ts.Identifier): ts.Node | undefined => {
  for (let scope: ts.Node | undefined = name.parent; scope !== undefined; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      const parameter = scope.parameters.find(
        (candidate) => ts.isParameterDeclaration(candidate) && bindsName(candidate.name, name.text),
      );
      if (parameter !== undefined) return parameter;
    } else if (
      ts.isBlock(scope) ||
      ts.isSourceFile(scope) ||
      ts.isModuleBlock(scope) ||
      ts.isCaseBlock(scope)
    ) {
      // A switch's clauses share one scope.
      const statements = ts.isCaseBlock(scope)
        ? scope.clauses.flatMap((clause) => [...clause.statements])
        : scope.statements;
      for (const statement of statements) {
        if (ts.isVariableStatement(statement)) {
          const declaration = declaresIn(statement.declarationList, name.text);
          if (declaration !== undefined) return declaration;
        } else if (
          (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
          statement.name?.text === name.text
        )
          return statement;
      }
    } else if (
      (ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) &&
      scope.initializer !== undefined &&
      ts.isVariableDeclarationList(scope.initializer)
    ) {
      const declaration = declaresIn(scope.initializer, name.text);
      if (declaration !== undefined) return declaration;
    } else if (ts.isCatchClause(scope) && scope.variableDeclaration !== undefined) {
      if (bindsName(scope.variableDeclaration.name, name.text)) return scope.variableDeclaration;
    }
  }
  return undefined;
};

/** Whether a path's base is the repository root as far as its file shows: it is built from
 * `import.meta.dir|dirname|url` or `process.cwd()`, directly or through the `const`s the names in
 * it refer to. A parameter, a `let`, a temp directory or an import is not. */
const repoRooted = (): ((node: ts.Node) => boolean) => {
  // Each declaration is decided once; one met again while it is being decided (a cycle) is not
  // rooted.
  const decided = new Map<ts.Node, boolean>();
  const rooted = (node: ts.Node): boolean => {
    if (isImportMetaPath(node) || isProcessCwd(node)) return true;
    // A function is not a path: what its body builds is not its value.
    if (ts.isFunctionLike(node)) return false;
    if (ts.isIdentifier(node)) {
      // A property name (`x.root`) is not a binding.
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return false;
      const declaration = declarationOf(node);
      if (
        declaration === undefined ||
        !ts.isVariableDeclaration(declaration) ||
        !ts.isIdentifier(declaration.name) ||
        declaration.initializer === undefined ||
        !ts.isVariableDeclarationList(declaration.parent) ||
        (declaration.parent.flags & ts.NodeFlags.Const) === 0
      )
        return false;
      const known = decided.get(declaration);
      if (known !== undefined) return known;
      decided.set(declaration, false);
      const result = rooted(declaration.initializer);
      decided.set(declaration, result);
      return result;
    }
    return node.forEachChild((child) => (rooted(child) ? true : undefined)) === true;
  };
  return rooted;
};

/** Whether a string in a test of `pkg` is data rather than a path the test reaches: the nearest call
 * it is an argument of, directly or nested in a larger value (an array, an object, a template, a
 * concatenation, a conditional, a cast), is to a function imported from the workspace's own sources
 * (the code under test), or to `expect` or a matcher on it. Any other call may open or start what it
 * is handed, and a string outside a call may be used for anything: neither is data. */
const testData = (sourceFile: ts.SourceFile, pkg: WorkspacePackage): ((node: ts.Node) => boolean) => {
  const ownNames = new Set<string>();
  const expectNames = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    const own = specifier.startsWith(".")
      ? pkg.sources.includes(resolve(dirname(sourceFile.fileName), specifier))
      : specifier === pkg.name || specifier.startsWith(`${pkg.name}/`);
    const clause = statement.importClause;
    if (own && clause?.name !== undefined) ownNames.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings === undefined) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (own) ownNames.add(bindings.name.text);
      continue;
    }
    for (const element of bindings.elements)
      if (own) ownNames.add(element.name.text);
      else if (specifier === "bun:test" && (element.propertyName ?? element.name).text === "expect")
        expectNames.add(element.name.text);
  }
  return (node) => {
    let value = node;
    while (
      ts.isArrayLiteralExpression(value.parent) ||
      ts.isObjectLiteralExpression(value.parent) ||
      ts.isPropertyAssignment(value.parent) ||
      ts.isSpreadElement(value.parent) ||
      ts.isTemplateSpan(value.parent) ||
      ts.isTemplateExpression(value.parent) ||
      ts.isConditionalExpression(value.parent) ||
      ts.isBinaryExpression(value.parent) ||
      ts.isParenthesizedExpression(value.parent) ||
      ts.isAsExpression(value.parent) ||
      ts.isTypeAssertion(value.parent) ||
      ts.isSatisfiesExpression(value.parent)
    )
      value = value.parent;
    const call = value.parent;
    if (!ts.isCallExpression(call) || call.expression === value) return false;
    // `module.match` is called on an imported name, `expect(x).not.toBe` on what `expect` returns.
    // What any other call returns is not known to be the code under test.
    let callee: ts.Expression = call.expression;
    let names = ownNames;
    while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) {
      if (ts.isCallExpression(callee)) names = expectNames;
      callee = callee.expression;
    }
    return (
      ts.isIdentifier(callee) &&
      (names.has(callee.text) || expectNames.has(callee.text)) &&
      declarationOf(callee) === undefined
    );
  };
};

/** The paths a file names that lie in another workspace. Three shapes, the ones the repository
 * uses: a string naming `apps|packages|integrations/<name>` (alone or inside a command line); a
 * `join`/`resolve` call whose consecutive string arguments spell such a path
 * (`join(root, "apps", "cli-and-mcp", "bin")`); and a path relative to the module itself
 * (`new URL("../../x", import.meta.url)`, `join(import.meta.dir, "../x")`) that resolves into
 * another workspace. Comments are not code and are not read.
 *
 * In a test, a `join`/`resolve` call builds a fixture, not a reach, when the argument before its
 * strings is not the repository root as far as the file shows (`join(tmp, "integrations", "x")`
 * under a temp directory): those strings are not read. In a source, a root the code is handed
 * (`join(checkout, "apps", "server")`) is how the application reaches a checkout, and counts.
 *
 * `testOf` is the workspace whose test the file is, or nothing for a source. A test's strings that
 * are data (`testData`) are not read either. */
const collectPathReferences = (
  file: string,
  sourceFile: ts.SourceFile,
  root: string,
  packages: readonly WorkspacePackage[],
  testOf: WorkspacePackage | undefined,
): readonly { readonly dir: string; readonly line: number; readonly path: string }[] => {
  const isRepoRooted = repoRooted();
  const isData = testOf === undefined ? () => false : testData(sourceFile, testOf);
  const found: { dir: string; line: number; path: string }[] = [];
  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const named = (node: ts.Node, text: string): void => {
    for (const match of text.matchAll(WORKSPACE_PATH)) {
      const path = match[1]!;
      const owner = ownerOf(join(root, path), packages);
      if (owner !== undefined)
        found.push({ dir: relative(root, owner.dir).split(sep).join("/"), line: lineOf(node), path });
    }
  };
  const relativeToModule = (node: ts.Node, segments: readonly string[]): void => {
    const target = relative(root, resolve(dirname(file), ...segments))
      .split(sep)
      .join("/");
    const owner = ownerOf(join(root, target), packages);
    if (owner !== undefined)
      found.push({
        dir: relative(root, owner.dir).split(sep).join("/"),
        line: lineOf(node),
        path: segments.join("/"),
      });
  };
  const visit = (node: ts.Node): void => {
    // A module specifier (`@corvi/contracts/integrations/jira`) is an import, checked above.
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    )
      return;
    const text = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
    if (text !== undefined) {
      if (!isData(node)) named(node, text);
    } else if (ts.isTemplateExpression(node)) {
      if (!isData(node)) {
        named(node, node.head.text);
        for (const span of node.templateSpans) named(node, span.literal.text);
      }
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "URL"
    ) {
      const [first, second] = node.arguments ?? [];
      const path = first === undefined ? undefined : literalText(first);
      if (path !== undefined && second !== undefined && isImportMetaPath(second) && path.startsWith("."))
        relativeToModule(node, [path]);
    } else if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : "";
      if (PATH_CALLS.has(callee)) {
        // Consecutive string arguments are one path; a non-literal breaks the run and is the base
        // of the next one. In a test, strings after a base that is not the repository root build a
        // fixture: neither the run nor its strings one by one are read.
        let run: string[] = [];
        let fixture = false;
        const flush = (): void => {
          if (run.length > 1 && !fixture) named(node, run.join("/"));
          run = [];
        };
        const skipped = new Set<ts.Node>();
        for (const argument of node.arguments) {
          const literal = ts.isStringLiteral(argument) ? argument.text : undefined;
          if (literal === undefined) {
            flush();
            fixture = testOf !== undefined && !isRepoRooted(argument);
          } else {
            run.push(literal);
            if (fixture) skipped.add(argument);
          }
        }
        flush();
        const [first, ...rest] = node.arguments;
        const segments = rest.map((argument) => (ts.isStringLiteral(argument) ? argument.text : undefined));
        if (
          first !== undefined &&
          isImportMetaPath(first) &&
          segments.length > 0 &&
          segments.every((segment) => segment !== undefined)
        )
          relativeToModule(node, segments as string[]);
        if (skipped.size > 0) {
          node.forEachChild((child) => (skipped.has(child) ? undefined : visit(child)));
          return;
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return found;
};

const isInside = (child: string, parent: string): boolean => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Whether `pkg` declares `target` in any of its manifest's dependency fields, devDependencies
 * included. */
const reaches = (pkg: WorkspacePackage, target: WorkspacePackage): boolean =>
  pkg.dependencies.has(target.name) || pkg.devDependencies.has(target.name);

const declared = (pkg: WorkspacePackage, specifier: string): boolean =>
  [...pkg.dependencies].some((name) => specifier === name || specifier.startsWith(`${name}/`));

const allowedExternal = (rule: GraphRule, specifier: string): boolean | undefined => {
  if (!rule.external) return undefined;
  return rule.external.some((name) => specifier === name || specifier.startsWith(`${name}/`));
};

const isBuiltin = (specifier: string): boolean =>
  builtins.has(specifier) || specifier.startsWith("node:") || specifier.startsWith("bun:");

export const checkArchitecture = async (root: string): Promise<readonly string[]> => {
  const config = readJson<ArchitectureConfig>(join(root, "architecture.json"));
  const packages = findWorkspaceDirs(root).map((dir) => {
    const pkg = readPackage(resolve(root, dir));
    // An integration workspace's tests are wherever it keeps them (`e2e/`, `scripts/`, …).
    return config.packages[pkg.name]?.integration === true
      ? { ...pkg, sources: [], tests: collectSources(pkg.dir, ".") }
      : pkg;
  });
  const sourceOf: ParsedSources = await parseSources([
    ...packages.flatMap((pkg) => [...pkg.sources, ...pkg.tests]),
    ...harnessImplementationSources(root),
  ]);
  const byName = new Map<string, WorkspacePackage>();
  const problems: string[] = [];

  for (const pkg of packages) {
    if (byName.has(pkg.name)) problems.push(`${relative(root, pkg.dir)}: duplicate package name ${pkg.name}`);
    byName.set(pkg.name, pkg);
    const rule = config.packages[pkg.name];
    if (!rule) {
      problems.push(`${relative(root, pkg.dir)}: no rule in architecture.json`);
      continue;
    }
    if (relative(root, pkg.dir).split(sep).join("/").startsWith("packages/ui-") && rule.browser !== true)
      problems.push(
        `architecture.json: ${pkg.name} is a UI package (${basename(pkg.dir)}) without "browser": true`,
      );
    for (const target of rule.dependsOn)
      if (!config.packages[target])
        problems.push(`architecture.json: ${pkg.name} depends on unknown ${target}`);
  }

  for (const name of Object.keys(config.packages))
    if (!byName.has(name)) problems.push(`architecture.json: rule for ${name} has no workspace package`);

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const visitPackage = (name: string): void => {
    if (visited.has(name)) return;
    if (visiting.has(name)) {
      problems.push(`architecture.json: dependency cycle: ${[...stack, name].join(" -> ")}`);
      return;
    }
    visiting.add(name);
    stack.push(name);
    for (const target of config.packages[name]?.dependsOn ?? []) if (byName.has(target)) visitPackage(target);
    stack.pop();
    visiting.delete(name);
    visited.add(name);
  };
  for (const pkg of packages) visitPackage(pkg.name);

  // Runtime edges: every path into another workspace is declared, and every declaration is used by
  // a source (a test naming the path does not keep an edge alive). An integration workspace has no
  // runtime edges: its tests reach only what its manifest declares, the declaration that selects it.
  const byDir = new Map(packages.map((pkg) => [relative(root, pkg.dir).split(sep).join("/"), pkg]));
  for (const pkg of packages) {
    const rule = config.packages[pkg.name];
    if (!rule) continue;
    const declaredRuntime = rule.runtime ?? {};
    if (rule.integration === true && Object.keys(declaredRuntime).length > 0)
      problems.push(
        `architecture.json: ${pkg.name} is an integration workspace: declare what its tests reach in its devDependencies, not as runtime edges`,
      );
    for (const target of Object.keys(declaredRuntime)) {
      if (!config.packages[target])
        problems.push(`architecture.json: ${pkg.name} has a runtime edge to unknown ${target}`);
      if (target === pkg.name) problems.push(`architecture.json: ${pkg.name} has a runtime edge to itself`);
    }
    const used = new Set<string>();
    for (const file of pkg.sources) {
      for (const reference of collectPathReferences(file, sourceOf(file), root, packages, undefined)) {
        const target = byDir.get(reference.dir);
        if (target === undefined || target === pkg) continue;
        used.add(target.name);
        if (!(target.name in declaredRuntime))
          problems.push(
            `${relative(root, file)}:${reference.line}: reaches ${target.name} by path without a runtime edge in architecture.json: ${reference.path}`,
          );
      }
    }
    for (const file of pkg.tests) {
      for (const reference of collectPathReferences(file, sourceOf(file), root, packages, pkg)) {
        const target = byDir.get(reference.dir);
        if (target === undefined || target === pkg) continue;
        if (rule.integration !== true) {
          if (!(target.name in declaredRuntime))
            problems.push(
              `${relative(root, file)}:${reference.line}: reaches ${target.name} by path without a runtime edge in architecture.json: ${reference.path}`,
            );
        } else if (!reaches(pkg, target))
          problems.push(
            `${relative(root, file)}:${reference.line}: reaches ${target.name} by path without declaring it in ${pkg.name}'s devDependencies: ${reference.path}`,
          );
      }
    }
    for (const target of Object.keys(declaredRuntime))
      if (!used.has(target) && config.packages[target])
        problems.push(
          `architecture.json: ${pkg.name}'s runtime edge to ${target} has no path reference left`,
        );
  }

  const report = (file: string, imported: ImportedModule, message: string): void => {
    problems.push(`${relative(root, file)}:${imported.line}: ${message}`);
  };

  for (const pkg of packages) {
    const rule = config.packages[pkg.name];
    if (!rule) continue;
    for (const file of pkg.sources) {
      for (const imported of collectImports(sourceOf(file))) {
        const specifier = imported.specifier;
        if (specifier.startsWith(".")) {
          const target = resolve(dirname(file), specifier);
          if (!isInside(target, pkg.dir))
            report(file, imported, `relative import escapes the package: ${specifier}`);
          continue;
        }
        const workspaceTarget = [...byName.values()].find(
          (candidate) => specifier === candidate.name || specifier.startsWith(`${candidate.name}/`),
        );
        if (workspaceTarget) {
          if (!declared(pkg, workspaceTarget.name))
            report(file, imported, `undeclared workspace dependency: ${workspaceTarget.name}`);
          if (!rule.dependsOn.includes(workspaceTarget.name))
            report(
              file,
              imported,
              `workspace dependency not allowed: ${pkg.name} -> ${workspaceTarget.name}`,
            );
          const exported =
            workspaceTarget.exports.has(specifier) ||
            [...workspaceTarget.exports].some(
              (entry) => entry.endsWith("/*") && specifier.startsWith(entry.slice(0, -1)),
            );
          if (!exported)
            report(file, imported, `deep import not exported by ${workspaceTarget.name}: ${specifier}`);
          if (rule.browser && /\/node(?:\/|$)/.test(specifier.slice(workspaceTarget.name.length)))
            report(file, imported, `a browser package may not import a Node entrypoint: ${specifier}`);
          continue;
        }
        if (isBuiltin(specifier)) {
          if (rule.browser) {
            report(file, imported, `a browser package may not import a Node built-in: ${specifier}`);
            continue;
          }
          if (rule.node) continue;
          const local = relative(pkg.dir, file);
          const inNodeAdapter = local.startsWith(`src${sep}node${sep}`);
          if (!inNodeAdapter)
            report(
              file,
              imported,
              `Node built-in imports belong in the node adapter entrypoint: ${specifier}`,
            );
          else if (allowedExternal(rule, specifier) === false)
            report(file, imported, `may not import a Node built-in: ${specifier}`);
          continue;
        }
        const allowed = allowedExternal(rule, specifier);
        if (allowed === false) report(file, imported, `external import not on the allowlist: ${specifier}`);
        else if (allowed === undefined && !declared(pkg, specifier))
          report(file, imported, `undeclared external dependency: ${specifier}`);
      }
    }
  }

  // A workspace's own tests: what they import is an edge of the graph `--affected` selects from, so
  // it must be declared like a source's (devDependencies count here) and may not reach into
  // another workspace's files. Which workspaces a test may use is not the rule's business: a test
  // may use whatever it declares. An integration workspace's tests may also import by relative
  // path the files of a workspace they declare, and the repository's files outside every workspace
  // except prose: a change to prose selects nothing, so a test reading it would not rerun.
  for (const pkg of packages) {
    const integration = config.packages[pkg.name]?.integration === true;
    for (const file of pkg.tests) {
      for (const imported of collectImports(sourceOf(file))) {
        const specifier = imported.specifier;
        if (specifier.startsWith(".")) {
          const target = resolve(dirname(file), specifier);
          if (isInside(target, pkg.dir)) continue;
          if (!integration) {
            report(file, imported, `relative import escapes the package: ${specifier}`);
            continue;
          }
          const owner = ownerOf(target, packages);
          if (owner === undefined) {
            const repoPath = relative(root, target).split(sep).join("/");
            if (!isInside(target, root) || isProse(repoPath))
              report(file, imported, `relative import reaches prose or outside the repository: ${specifier}`);
          } else if (!reaches(pkg, owner))
            report(file, imported, `relative import into undeclared workspace ${owner.name}: ${specifier}`);
          continue;
        }
        const workspaceTarget = [...byName.values()].find(
          (candidate) => specifier === candidate.name || specifier.startsWith(`${candidate.name}/`),
        );
        if (
          workspaceTarget !== undefined &&
          workspaceTarget !== pkg &&
          !declared(pkg, workspaceTarget.name) &&
          !pkg.devDependencies.has(workspaceTarget.name)
        )
          report(file, imported, `undeclared workspace dependency: ${workspaceTarget.name}`);
      }
    }
  }

  // Writing change.json has one lock, and it lives with the store (`@corvi/changes/node`): a
  // module that writes the record itself must import it, or its writes are outside the revisions
  // every conditional writer relies on. The node adapter is the lock's home and needs no import.
  const writesRecord = (text: string): boolean =>
    text.includes('"change.json"') && /\b(writeAtomic|writeFile|rename|write)\(/.test(text);
  for (const pkg of packages) {
    for (const file of pkg.sources) {
      if (pkg.name === "@corvi/changes" && relative(pkg.dir, file).startsWith(`src${sep}node${sep}`))
        continue;
      if (!writesRecord(readFileSync(file, "utf8"))) continue;
      const importsLock = collectImports(sourceOf(file)).some(
        (imported) => imported.specifier === "@corvi/changes/node",
      );
      if (!importsLock)
        problems.push(
          `${relative(root, file)}: writes change.json without importing the record lock from @corvi/changes/node`,
        );
    }
  }

  // Only a harness's implementation names it (`scripts/harness-names.ts`): everything else asks the
  // registry, so a harness is added or removed in one place.
  problems.push(...harnessNameProblems(root, packages, declaredHarnessNames(root, sourceOf), sourceOf));
  // What a comment or a guide points at, in backticks or with a link, is there (`scripts/code-references.ts`): a move
  // fails here rather than in a reader's hands.
  problems.push(...codeReferenceProblems(root, packages, sourceOf));

  return problems;
};

const main = async (): Promise<void> => {
  const root = resolve(process.argv[2] ?? process.cwd());
  let problems: readonly string[];
  try {
    problems = await checkArchitecture(root);
  } catch (cause) {
    console.error(`architecture: ${cause instanceof Error ? cause.message : String(cause)}`);
    process.exitCode = 1;
    return;
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`architecture: ${problem}`);
    console.error(`architecture: ${problems.length} violation(s)`);
    process.exitCode = 1;
    return;
  }
  console.log("architecture: no violations");
};

if (import.meta.main) await main();
