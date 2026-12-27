/**
 * Print a module's exported surface — names, full types, and doc summaries, every body elided.
 * What a reader (or an agent) needs to work against a module, without paying for its
 * implementation.
 *
 *   bun run outline packages/changes/src/record.ts  # one file
 *   bun run outline apps/server/src/integrations        # a directory: its index.ts, or its .ts files
 *   bun run outline packages/changes/src/record.ts apps/server/src/capabilities/shell.ts  # several
 *
 * The types come from the compiler, not from a mirror kept in step by hand: an Effect signature
 * carries the errors and requirements (`Effect<A, E, R>`), so an outline is enough to plan
 * against a module and the implementation is only opened when it is being changed.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as ts from "typescript/ast";
import { API, type Checker, type Program, SymbolFlags, type Symbol, TypeFormatFlags } from "typescript/async";

/** The project's own options, so `./x.ts` imports resolve the way the build resolves them. */
async function programFor(api: API, files: readonly string[]): Promise<Program> {
  const configPath = resolve("tsconfig.json");
  if (!existsSync(configPath)) throw new Error("no tsconfig.json found — run from the repository root");
  const config = await api.parseConfigFile(configPath);
  const [error] = config.errors;
  if (error) throw new Error(error.text);
  return api.createProgram(files, { ...config.options, noEmit: true });
}

/** The files a path stands for: a file itself, or a directory's index.ts (or its .ts files). */
function filesOf(path: string): string[] {
  const abs = resolve(path);
  if (!existsSync(abs)) {
    console.error(`no such path: ${path}`);
    process.exit(1);
  }
  if (!statSync(abs).isDirectory()) return [abs];
  const index = join(abs, "index.ts");
  if (existsSync(index)) return [index];
  return readdirSync(abs)
    .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
    .sort()
    .map((name) => join(abs, name));
}

/** The node of a declaration's or member's name, when it has one: not every kind does. */
const nameOf = (node: ts.Node): ts.Node | undefined => (node as { readonly name?: ts.Node }).name;

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && Boolean(node.modifiers?.some((modifier) => modifier.kind === kind));

/** The exported statements of one file, in source order, as lines of an outline. */
async function outlineOf(source: ts.SourceFile, checker: Checker): Promise<string[]> {
  const lines: string[] = [];
  const format = TypeFormatFlags.NoTruncation | TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

  const typeOf = async (symbol: Symbol, node: ts.Node): Promise<string> =>
    checker.typeToString(await checker.getTypeOfSymbolAtLocation(symbol, node), node, format);

  /** Where a symbol is declared first. */
  const declarationOf = async (symbol: Symbol | undefined): Promise<ts.Declaration | undefined> =>
    symbol?.declarations[0]?.resolve();

  /** The symbol a name stands for, through an import or a re-export. */
  const targetOf = async (name: ts.Node): Promise<Symbol | undefined> => {
    const symbol = await checker.getSymbolAtLocation(name);
    return symbol && symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };

  const docOf = async (symbol: Symbol | undefined): Promise<string> => {
    const text = symbol ? (await symbol.getDocumentationComment(checker)).trim() : "";
    return text
      .split("\n")
      .map((line) => `    ${line}`.trimEnd())
      .join("\n");
  };

  /** `name(params): return`, bodies never involved. */
  const signatureOf = async (node: ts.SignatureDeclaration): Promise<string> => {
    const name = nameOf(node)?.getText() ?? "(anonymous)";
    const signature = await checker.getSignatureFromDeclaration(node);
    if (await checker.isUnknownSignature(signature)) return `${name}(?)`;
    const params: string[] = [];
    for (const parameter of await signature.getParameters()) {
      const declaration = (await parameter.valueDeclaration?.resolve()) as
        ts.ParameterDeclaration | undefined;
      const rest = declaration?.dotDotDotToken ? "..." : "";
      const optional = parameter.flags & SymbolFlags.Optional ? "?" : "";
      // A destructured parameter has no name of its own: the checker calls it `__0`, which
      // tells a reader nothing, so say what it is instead.
      const name = declaration && !ts.isIdentifier(declaration.name) ? "props" : parameter.name;
      params.push(`${rest}${name}${optional}: ${await typeOf(parameter, node)}`);
    }
    const typeParams = node.typeParameters?.length
      ? `<${node.typeParameters.map((tp) => tp.getText()).join(", ")}>`
      : "";
    const returns = await checker.typeToString(await signature.getReturnType(), node, format);
    return `${name}${typeParams}(${params.join(", ")})${returns === "void" ? "" : `: ${returns}`}`;
  };

  const provenance = (node: ts.Node): string => {
    const file = node.getSourceFile();
    return file === source ? "" : `  — from ${relative(dirname(source.fileName), file.fileName)}`;
  };

  const describe = async (symbol: Symbol, node: ts.Node): Promise<string> => {
    if (ts.isVariableDeclaration(node)) return `${node.name.getText()}: ${await typeOf(symbol, node)}`;
    if (ts.isFunctionDeclaration(node)) return signatureOf(node);
    if (ts.isMethodDeclaration(node)) return signatureOf(node);
    if (ts.isPropertyDeclaration(node)) return `${node.name.getText()}: ${await typeOf(symbol, node)}`;
    return nameOf(node)?.getText() ?? "?";
  };

  /** Print one exported declaration, however it is written, with its doc. A re-export's
   * provenance (`note`) is appended to a single-line signature or set above a multi-line one. */
  const printDeclaration = async (
    node: ts.Declaration,
    symbol: Symbol | undefined,
    note = "",
  ): Promise<void> => {
    const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
    if (ts.isVariableDeclaration(node)) {
      lines.push(`export const ${await describe(symbol!, node)}${note}`);
    } else if (ts.isFunctionDeclaration(node)) {
      lines.push(`export ${isDefault ? "default " : ""}function ${await signatureOf(node)}${note}`);
    } else if (ts.isClassDeclaration(node)) {
      await printClass(node, note);
    } else if (
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node)
    ) {
      if (note) lines.push(`// ${note.trim().replace(/^— /, "")}`);
      lines.push(node.getText());
    } else {
      lines.push(`export ${node.getText().split("\n")[0]!.trimEnd()}${note}`);
    }
    const doc = await docOf(symbol);
    if (doc) lines.push(doc);
  };

  const printClass = async (node: ts.ClassDeclaration, note = ""): Promise<void> => {
    const name = node.name?.getText() ?? "?";
    const typeParams = node.typeParameters?.length
      ? `<${node.typeParameters.map((tp) => tp.getText()).join(", ")}>`
      : "";
    const heritage = (node.heritageClauses ?? [])
      .map(
        (clause) =>
          ` ${clause.token === ts.SyntaxKind.ExtendsKeyword ? "extends" : "implements"} ` +
          clause.types.map((type) => type.getText()).join(", "),
      )
      .join("");
    lines.push(`export class ${name}${typeParams}${heritage}${note}`);
    const doc = await docOf(await checker.getSymbolAtLocation(node.name ?? node));
    if (doc) lines.push(doc);
    for (const member of node.members) {
      if (hasModifier(member, ts.SyntaxKind.PrivateKeyword)) continue;
      if (hasModifier(member, ts.SyntaxKind.ProtectedKeyword)) continue;
      const name = nameOf(member);
      if (!name && !ts.isConstructorDeclaration(member)) continue;
      if (ts.isConstructorDeclaration(member)) {
        lines.push(`    constructor(args)`);
        continue;
      }
      if (ts.isMethodDeclaration(member)) {
        lines.push(`    ${await signatureOf(member)}`);
        continue;
      }
      const symbol = await checker.getSymbolAtLocation(name!);
      if (symbol) lines.push(`    ${await describe(symbol, member)}`);
    }
  };

  for (const statement of source.statements) {
    // `export { … } from` and `export default` are statements of their own, not modified ones.
    const exported =
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement) ||
      hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isExportDeclaration(statement)) {
      const specifier =
        statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          ? statement.moduleSpecifier.text
          : undefined;
      // A re-export from the project is worth resolving to the original signature; one from a
      // dependency is not (the outline is for this codebase).
      const local = !specifier || specifier.startsWith(".");
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          const target = await targetOf(element.name);
          const node = local ? await declarationOf(target) : undefined;
          if (!target || !node) {
            lines.push(`export { ${element.name.getText()} }${specifier ? ` from "${specifier}"` : ""}`);
            continue;
          }
          await printDeclaration(node, target, provenance(node));
        }
        continue;
      }
      if (clause && ts.isNamespaceExport(clause)) {
        lines.push(`export * as ${clause.name.getText()} from "${specifier}"`);
        continue;
      }
      lines.push(`export * from "${specifier}"`);
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        await printDeclaration(declaration, await checker.getSymbolAtLocation(declaration.name));
      }
      continue;
    }

    if (ts.isFunctionDeclaration(statement) && statement.name) {
      await printDeclaration(statement, await checker.getSymbolAtLocation(statement.name));
      continue;
    }

    if (ts.isClassDeclaration(statement)) {
      await printDeclaration(statement, await checker.getSymbolAtLocation(statement.name!));
      continue;
    }

    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      await printDeclaration(statement, await checker.getSymbolAtLocation(statement.name!));
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      const expression = statement.expression;
      if (ts.isIdentifier(expression)) {
        const target = await targetOf(expression);
        const node = await declarationOf(target);
        if (target && node) {
          lines.push(`export default ${expression.getText()}: ${await typeOf(target, node)}`);
          const doc = await docOf(target);
          if (doc) lines.push(doc);
        } else {
          lines.push(`export default ${expression.getText()}`);
        }
      } else if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) {
        lines.push(`export default ${await signatureOf(expression)}`);
      } else if (ts.isSatisfiesExpression(expression)) {
        // An extension module, almost always: its shape is the Extension type plus the surfaces
        // it actually declares, which is the whole point of an outline for one.
        const inner = expression.expression;
        const target = expression.type.getText();
        if (ts.isObjectLiteralExpression(inner)) {
          const keys = inner.properties.map((property) => nameOf(property)?.getText() ?? "…");
          lines.push(`export default { ${keys.join(", ")} } satisfies ${target}`);
        } else {
          lines.push(`export default { … } satisfies ${target}`);
        }
      } else {
        lines.push(`export default ${expression.getText().split("\n")[0]!.trimEnd()}`);
      }
      continue;
    }
  }

  return lines;
}

// --- run ------------------------------------------------------------------------------------

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error("usage: bun run outline <file|directory> [more...]");
  process.exit(1);
}

const files = paths.flatMap(filesOf);
const api = new API();
try {
  const program = await programFor(api, files);
  const { checker } = program.getProject();
  for (const file of files) {
    const source = await program.getSourceFile(file);
    if (!source) {
      console.error(`not part of the project: ${file}`);
      continue;
    }
    const lines = await outlineOf(source, checker);
    console.log(`# ${relative(process.cwd(), file)}\n`);
    console.log(lines.length ? lines.join("\n\n") : "(no exports)");
    console.log();
  }
} finally {
  await api.close();
}
