import { LanguageDescription, LanguageSupport, StreamLanguage } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { Extension } from "@codemirror/state";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { java } from "@codemirror/lang-java";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { kotlin, scala } from "@codemirror/legacy-modes/mode/clike";
import { shell } from "@codemirror/legacy-modes/mode/shell";

/**
 * The languages a fenced code block may name, for the editor to highlight inside the fence: the
 * ones plans actually fence — data formats, web, the JVM's, scripts and shell.
 *
 * The page is one bundle with no runtime imports (`apps/web/test/bundle.test.ts`), so every language here
 * is statically bundled and this list is the bundle's weight: add to it deliberately. A fence
 * naming anything else, or nothing, stays one plain tone. `@codemirror/language-data` is
 * avoided: its lazy loaders would all land in the one bundle anyway.
 *
 * The supports are constructed here rather than loaded on demand — they are in the bundle either
 * way, and a constructed support is used on the fence's first parse, so code is colored the
 * moment it is drawn rather than in the moment after. A Lezer grammar exists for some; Kotlin
 * and Scala (like shell) ride `@codemirror/legacy-modes`' stream parsers — there is no grammar
 * for either — which color a little more coarsely but read as code.
 */
export const fencedCodeLanguages: readonly LanguageDescription[] = [
  LanguageDescription.of({
    name: "bash",
    alias: ["sh", "shell", "zsh"],
    support: new LanguageSupport(StreamLanguage.define(shell)),
  }),
  LanguageDescription.of({ name: "css", support: css() }),
  LanguageDescription.of({ name: "html", alias: ["htm"], support: html() }),
  LanguageDescription.of({ name: "java", support: java() }),
  LanguageDescription.of({
    name: "javascript",
    alias: ["js", "mjs", "cjs", "node"],
    support: javascript({ jsx: true }),
  }),
  LanguageDescription.of({ name: "json", support: json() }),
  LanguageDescription.of({
    name: "kotlin",
    alias: ["kt", "kts"],
    support: new LanguageSupport(StreamLanguage.define(kotlin)),
  }),
  LanguageDescription.of({ name: "python", alias: ["py"], support: python() }),
  LanguageDescription.of({
    name: "scala",
    alias: ["sc", "sbt"],
    support: new LanguageSupport(StreamLanguage.define(scala)),
  }),
  LanguageDescription.of({ name: "sql", support: sql() }),
  LanguageDescription.of({
    name: "typescript",
    alias: ["ts", "mts", "cts", "tsx"],
    support: javascript({ typescript: true, jsx: true }),
  }),
  LanguageDescription.of({ name: "yaml", alias: ["yml"], support: yaml() }),
];

/** Markdown, with fenced code colored in the languages above: the plan's, the notes', and any
 * `.md` file the file browser opens. */
export const markdownSource: Extension = markdown({
  base: markdownLanguage,
  codeLanguages: fencedCodeLanguages,
});

/** A file's extension, as the language list names it. Only languages already bundled above: a
 * file of any other kind opens uncolored rather than adding weight to the one bundle. */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  css: "css",
  html: "html",
  htm: "html",
  java: "java",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  json: "json",
  jsonc: "json",
  kt: "kotlin",
  kts: "kotlin",
  py: "python",
  scala: "scala",
  sc: "scala",
  sbt: "scala",
  sql: "sql",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  yaml: "yaml",
  yml: "yaml",
};

/** A file's extension in lower case; a dotfile has none: `.ts` in a folder is not TypeScript. */
const extensionOf = (name: string): string => {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
};

const isMarkdownFile = (name: string): boolean => ["md", "markdown", "mdx"].includes(extensionOf(name));

/** Whether a file reads as a Markdown document. A script's and a container profile's are Markdown
 * files by name only: below their settings is a shell script or a Containerfile. */
export const isMarkdownDocument = (name: string): boolean =>
  isMarkdownFile(name) && !/\.(?:script|container)\.md$/i.test(name);

/** The grammar the file browser opens a file with, from its name: Markdown for `.md`, a bundled
 * language for the extensions above, and none — plain text — for anything else. */
export const languageForFile = (name: string): Extension => {
  if (isMarkdownFile(name)) return markdownSource;
  const language = LANGUAGE_BY_EXTENSION[extensionOf(name)];
  const found = language ? LanguageDescription.matchLanguageName(fencedCodeLanguages, language, false) : null;
  return found?.support ?? [];
};
