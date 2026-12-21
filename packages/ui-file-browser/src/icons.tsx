/**
 * The browser's own icons: a folder, a file, and a few kinds of file told apart by extension. Drawn
 * inline at 16px in `currentColor`, so the stylesheet colours them per kind and every theme
 * applies. A host gives its own types theirs through `iconFor`.
 */
import type { JSX } from "react";
import type { FileEntry } from "./provider.ts";

export type IconKind =
  "folder" | "folder-open" | "file" | "code" | "markdown" | "data" | "shell" | "image" | "config" | "archive";

const EXTENSIONS: Readonly<Record<string, IconKind>> = {
  ts: "code",
  tsx: "code",
  js: "code",
  jsx: "code",
  mjs: "code",
  cjs: "code",
  py: "code",
  rs: "code",
  go: "code",
  java: "code",
  kt: "code",
  c: "code",
  h: "code",
  cpp: "code",
  cs: "code",
  rb: "code",
  swift: "code",
  css: "code",
  html: "code",
  md: "markdown",
  mdx: "markdown",
  json: "data",
  jsonc: "data",
  yaml: "data",
  yml: "data",
  toml: "data",
  xml: "data",
  csv: "data",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  svg: "image",
  webp: "image",
  ico: "image",
  lock: "config",
  env: "config",
  ini: "config",
  conf: "config",
  zip: "archive",
  gz: "archive",
  tar: "archive",
  tgz: "archive",
};

/** Files known by their whole name rather than an extension. */
const NAMES: Readonly<Record<string, IconKind>> = {
  ".gitignore": "config",
  ".gitattributes": "config",
  ".editorconfig": "config",
  ".prettierrc": "config",
  ".npmrc": "config",
  dockerfile: "config",
  makefile: "config",
};

export const iconKindOf = (entry: FileEntry, expanded: boolean): IconKind => {
  if (entry.kind === "directory") return expanded ? "folder-open" : "folder";
  const name = entry.name.toLowerCase();
  // Own keys only: a file named `constructor` is not the tables' prototype.
  if (Object.hasOwn(NAMES, name)) return NAMES[name] ?? "file";
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : "";
  return Object.hasOwn(EXTENSIONS, extension) ? (EXTENSIONS[extension] ?? "file") : "file";
};

/** The shapes, on a 16×16 grid, stroked. */
const PATHS: Readonly<Record<IconKind, JSX.Element>> = {
  folder: <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.5 3.5h-4a1 1 0 0 0-1 1Z" />,
  "folder-open": (
    <path d="M1.5 12.5v-8a1 1 0 0 1 1-1h4L8 5.5h4.5a1 1 0 0 1 1 1v1M1.5 12.5l2-5h11l-2 5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z" />
  ),
  file: <path d="M3.5 1.5h6l3 3v10h-9Zm6 0v3h3" />,
  code: (
    <>
      <path d="M3.5 1.5h6l3 3v10h-9Zm6 0v3h3" />
      <path d="M6.5 8 5 9.5 6.5 11M9.5 8 11 9.5 9.5 11" />
    </>
  ),
  markdown: (
    <>
      <path d="M3.5 1.5h6l3 3v10h-9Zm6 0v3h3" />
      <path d="M5.5 12V8l1.5 2 1.5-2v4M10.5 8v4" />
    </>
  ),
  data: (
    <>
      <path d="M3.5 1.5h6l3 3v10h-9Zm6 0v3h3" />
      <path d="M6.5 7.5c-1 0-1 .8-1 1.5s-.5 1-.5 1 .5.3.5 1 0 1.5 1 1.5M9.5 7.5c1 0 1 .8 1 1.5s.5 1 .5 1-.5.3-.5 1 0 1.5-1 1.5" />
    </>
  ),
  shell: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1" />
      <path d="m4 6 2 2-2 2M7.5 10.5h4" />
    </>
  ),
  image: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1" />
      <path d="m1.5 11 4-4 3 3 2-2 4 4" />
      <circle cx="10.5" cy="5.5" r="1" />
    </>
  ),
  config: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
    </>
  ),
  archive: (
    <>
      <path d="M3.5 1.5h9v13h-9Z" />
      <path d="M8 1.5v1M8 3.5v1M8 5.5v1M7 8h2v2.5H7Z" />
    </>
  ),
};

export function FileIcon({ kind }: { readonly kind: IconKind }): JSX.Element {
  return (
    <svg
      className={`fb-icon fb-icon-${kind}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[kind]}
    </svg>
  );
}

/** The toolbar's glyphs, drawn the same way. */
export type ToolGlyph = "new-file" | "new-folder" | "template" | "actions" | "collapse" | "keys" | "chevron";

const TOOL_PATHS: Readonly<Record<ToolGlyph, JSX.Element>> = {
  "new-file": (
    <>
      <path d="M8.5 14.5h-5v-13h6l3 3v4m-3-7v3h3" />
      <path d="M12.5 10.5v4M10.5 12.5h4" />
    </>
  ),
  "new-folder": (
    <>
      <path d="M8 13.5H2.5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h4L8 5.5h5.5a1 1 0 0 1 1 1V9" />
      <path d="M12.5 10.5v4M10.5 12.5h4" />
    </>
  ),
  template: (
    <>
      <path d="M3.5 1.5h6l3 3v10h-9Zm6 0v3h3" />
      <path d="M5.5 8.5h5M5.5 11h3" />
    </>
  ),
  actions: (
    <>
      <circle cx="3.5" cy="8" r="1" />
      <circle cx="8" cy="8" r="1" />
      <circle cx="12.5" cy="8" r="1" />
    </>
  ),
  collapse: <path d="m4.5 5.5 3.5-3 3.5 3M4.5 10.5l3.5 3 3.5-3" transform="rotate(180 8 8)" />,
  keys: (
    <>
      <rect x="1.5" y="4" width="13" height="8" rx="1" />
      <path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6" />
    </>
  ),
  chevron: <path d="m6 4 4 4-4 4" />,
};

export function ToolIcon({ glyph }: { readonly glyph: ToolGlyph }): JSX.Element {
  return (
    <svg
      className="fb-tool-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {TOOL_PATHS[glyph]}
    </svg>
  );
}
