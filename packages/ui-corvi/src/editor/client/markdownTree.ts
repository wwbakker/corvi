/**
 * A Markdown document as a tree of what it says, for the rendered view (`MarkdownView.tsx`): read
 * from the parse tree the source editor colors from, so the two cannot disagree on what is a
 * heading. No HTML comes out of it: a document's own HTML is text here.
 */
import { markdownLanguage } from "@codemirror/lang-markdown";

type SyntaxNode = ReturnType<typeof markdownLanguage.parser.parse>["topNode"];

export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "break" }
  | {
      readonly kind: "strong" | "emphasis" | "strikethrough" | "subscript" | "superscript";
      readonly children: readonly Inline[];
    }
  | {
      readonly kind: "link";
      readonly href: string;
      readonly title?: string;
      readonly children: readonly Inline[];
    }
  | { readonly kind: "image"; readonly src: string; readonly alt: string };

export type ColumnAlignment = "left" | "center" | "right" | undefined;

export type ListItem = {
  /** Whether a task is done; absent on an item that is no task. */
  readonly done?: boolean;
  readonly children: readonly Block[];
};

/** A part of a document, and the line of its source it starts on, counted from 1. */
export type Block = BlockContent & { readonly line: number };

type BlockContent =
  | {
      readonly kind: "heading";
      readonly level: number;
      /** What a `#…` link in the document names it by, unique in the document. */
      readonly slug: string;
      readonly children: readonly Inline[];
    }
  | { readonly kind: "paragraph"; readonly children: readonly Inline[] }
  | { readonly kind: "code"; readonly language: string; readonly text: string }
  /** The block of settings a typed file starts with, as written. */
  | { readonly kind: "frontmatter"; readonly text: string }
  /** The document's own HTML, as written. */
  | { readonly kind: "html"; readonly text: string }
  | { readonly kind: "quote"; readonly children: readonly Block[] }
  | {
      readonly kind: "list";
      /** The first number of an ordered list; absent on a bulleted one. */
      readonly start?: number;
      /** No blank line between or in its items: they are drawn close together. */
      readonly tight: boolean;
      readonly items: readonly ListItem[];
    }
  | {
      readonly kind: "table";
      readonly align: readonly ColumnAlignment[];
      readonly header: readonly (readonly Inline[])[];
      readonly rows: readonly (readonly (readonly Inline[])[])[];
    }
  | { readonly kind: "rule" };

/** The named entities people write in prose; any other is shown as written. */
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  times: "×",
  larr: "←",
  uarr: "↑",
  rarr: "→",
  darr: "↓",
  harr: "↔",
  le: "≤",
  ge: "≥",
  ne: "≠",
};

const decodeEntity = (entity: string): string => {
  const numeric = /^&#(?:x([0-9a-f]+)|([0-9]+));$/i.exec(entity);
  if (numeric === null) return ENTITIES[entity.slice(1, -1)] ?? entity;
  const point = numeric[1] === undefined ? Number(numeric[2]) : Number.parseInt(numeric[1], 16);
  const valid = point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff);
  return valid ? String.fromCodePoint(point) : "\ufffd";
};

/** A link's address or title as it reads, its escapes and entities undone. */
const unescaped = (text: string): string =>
  text.replace(
    /\\([!-/:-@[-`{-~])|&(?:#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi,
    (written: string, escaped: string | undefined) => escaped ?? decodeEntity(written),
  );

const childrenOf = (node: SyntaxNode): readonly SyntaxNode[] => {
  const children: SyntaxNode[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) children.push(child);
  return children;
};

/** Two spellings of one reference name are one name. */
const referenceName = (label: string): string => label.trim().replace(/\s+/g, " ").toLowerCase();

type Reference = { readonly href: string; readonly title?: string };

/** What reading a node takes: the text its positions are in, the document's references, and the
 * line of the document a position is on. */
type Source = {
  readonly text: string;
  readonly references: ReadonlyMap<string, Reference>;
  readonly lineAt: (position: number) => number;
};

const sliceOf = (source: { readonly text: string }, node: SyntaxNode): string =>
  source.text.slice(node.from, node.to);

/** The address and title written after `from`: past a link's label, which can hold an address of
 * its own. Undefined where none is written; `[a]()` writes an empty one. */
const targetOf = (text: string, node: SyntaxNode, from: number): Reference | undefined => {
  const parts = childrenOf(node).filter((part) => part.from >= from);
  const url = parts.find((part) => part.name === "URL");
  const title = parts.find((part) => part.name === "LinkTitle");
  if (url === undefined && !parts.some((part) => part.name === "LinkMark")) return undefined;
  const address = url === undefined ? "" : text.slice(url.from, url.to);
  const href = unescaped(address.replace(/^<(.*)>$/s, "$1").trim());
  return title === undefined
    ? { href }
    : { href, title: unescaped(text.slice(title.from + 1, title.to - 1)) };
};

/** Every reference the document defines; the first of a name is the one used. */
const referencesOf = (text: string, top: SyntaxNode): ReadonlyMap<string, Reference> => {
  const references = new Map<string, Reference>();
  top.cursor().iterate((entered) => {
    if (entered.name !== "LinkReference") return;
    const label = entered.node.getChild("LinkLabel");
    if (label === null) return;
    const target = targetOf(text, entered.node, label.to);
    if (target === undefined) return;
    const name = referenceName(text.slice(label.from + 1, label.to - 1));
    if (!references.has(name)) references.set(name, target);
  });
  return references;
};

/** What inline content says without its markup: an image's alt text, a heading's slug. */
export const plainText = (inlines: readonly Inline[]): string =>
  inlines
    .map((inline) => {
      switch (inline.kind) {
        case "text":
        case "code":
          return inline.text;
        case "break":
          return " ";
        case "image":
          return inline.alt;
        default:
          return plainText(inline.children);
      }
    })
    .join("");

/** Neighbouring texts as one, so a sentence with an escape in it is one piece. */
const joined = (inlines: readonly Inline[]): readonly Inline[] =>
  inlines.reduce<Inline[]>((done, inline) => {
    const last = done.at(-1);
    if (inline.kind === "text" && last?.kind === "text")
      done[done.length - 1] = { kind: "text", text: last.text + inline.text };
    else if (inline.kind !== "text" || inline.text !== "") done.push(inline);
    return done;
  }, []);

/** Inline content as a link's label: one link holds no other, so an address in it is text and an
 * image (a badge) its name. */
const labelOf = (inlines: readonly Inline[]): readonly Inline[] =>
  joined(
    inlines.flatMap((inline): readonly Inline[] => {
      switch (inline.kind) {
        case "text":
        case "code":
        case "break":
          return [inline];
        case "image":
          return [textOf(inline.alt === "" ? inline.src : inline.alt)];
        case "link":
          return labelOf(inline.children);
        default:
          return [{ ...inline, children: labelOf(inline.children) }];
      }
    }),
  );

const STYLED: Readonly<
  Record<string, "strong" | "emphasis" | "strikethrough" | "subscript" | "superscript">
> = {
  StrongEmphasis: "strong",
  Emphasis: "emphasis",
  Strikethrough: "strikethrough",
  Subscript: "subscript",
  Superscript: "superscript",
};

/** The marks of a construct and what is not shown of a document: they say nothing themselves. */
const isMark = (name: string): boolean => name.endsWith("Mark") || name === "Comment";

const textOf = (text: string): Inline => ({ kind: "text", text });

/** An address without its scheme as a link goes to it: a mailbox or a site. */
const autolinked = (address: string): string =>
  /^[a-z][a-z0-9+.-]*:/i.test(address)
    ? address
    : address.includes("@") && !address.includes("/")
      ? `mailto:${address}`
      : `https://${address}`;

const linkOf = (source: Source, node: SyntaxNode): readonly Inline[] => {
  const [open, close] = childrenOf(node).filter((part) => part.name === "LinkMark");
  if (open === undefined || close === undefined) return [textOf(sliceOf(source, node))];
  const children = inlinesIn(source, node, open.to, close.from);
  const label = node.getChild("LinkLabel");
  const written = label === null ? "" : source.text.slice(label.from + 1, label.to - 1);
  const name = referenceName(written === "" ? source.text.slice(open.to, close.from) : written);
  const target = targetOf(source.text, node, close.to) ?? source.references.get(name);
  // `[ ]`, `array[0]`: brackets that name nothing are the brackets that were written.
  if (target === undefined) return inlinesIn(source, node, node.from, node.to, true);
  if (node.name === "Image") return [{ kind: "image", src: target.href, alt: plainText(children) }];
  return [{ kind: "link", ...target, children: labelOf(children) }];
};

const inlineOf = (source: Source, node: SyntaxNode): readonly Inline[] => {
  const styled = STYLED[node.name];
  if (styled !== undefined) return [{ kind: styled, children: inlinesIn(source, node, node.from, node.to) }];
  switch (node.name) {
    case "InlineCode": {
      const marks = childrenOf(node).filter((part) => part.name === "CodeMark");
      const code = source.text
        .slice(marks[0]?.to ?? node.from, marks.at(-1)?.from ?? node.to)
        .replace(/\s*\n[\s>]*/g, " ");
      // One space inside each mark is the marks' own: it is how code starts with a backtick.
      return [{ kind: "code", text: /^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code }];
    }
    case "Link":
    case "Image":
      return linkOf(source, node);
    case "Autolink": {
      const url = node.getChild("URL");
      return url === null ? [textOf(sliceOf(source, node))] : inlineOf(source, url);
    }
    case "URL": {
      const address = sliceOf(source, node);
      return [{ kind: "link", href: autolinked(address), children: [textOf(address)] }];
    }
    case "Escape":
      return [textOf(sliceOf(source, node).slice(1))];
    case "Entity":
      return [textOf(decodeEntity(sliceOf(source, node)))];
    case "HardBreak":
      return [{ kind: "break" }];
    case "HTMLTag":
      return /^<br\s*\/?>$/i.test(sliceOf(source, node))
        ? [{ kind: "break" }]
        : [textOf(sliceOf(source, node))];
    default:
      return [textOf(sliceOf(source, node))];
  }
};

/** The inline content of a node between two positions, without its marks (`marks` keeps the
 * brackets of a link that is none). */
const inlinesIn = (
  source: Source,
  node: SyntaxNode,
  from: number,
  to: number,
  marks = false,
): readonly Inline[] => {
  const found: Inline[] = [];
  let at = from;
  for (const child of childrenOf(node)) {
    if (child.from < at || child.to > to) continue;
    found.push(textOf(source.text.slice(at, child.from)));
    if (marks && (child.name === "LinkMark" || child.name === "LinkLabel"))
      found.push(textOf(sliceOf(source, child)));
    else if (!isMark(child.name)) found.push(...inlineOf(source, child));
    at = child.to;
  }
  found.push(textOf(source.text.slice(at, to)));
  return joined(found);
};

/** Inline content without the space around it: what is left of `# Title #` between its marks. */
const trimmed = (inlines: readonly Inline[]): readonly Inline[] =>
  joined(
    inlines.map((inline, index) => {
      if (inline.kind !== "text") return inline;
      const start = index === 0 ? inline.text.trimStart() : inline.text;
      return textOf(index === inlines.length - 1 ? start.trimEnd() : start);
    }),
  );

const paragraphOf = (source: Source, node: SyntaxNode, from = node.from): BlockContent => ({
  kind: "paragraph",
  children: trimmed(inlinesIn(source, node, from, node.to)),
});

/** The code of a block: its pieces, which a quote or a list puts its own marks between. */
const codeOf = (source: Source, node: SyntaxNode): string =>
  childrenOf(node)
    .filter((part) => part.name === "CodeText")
    .map((part) => sliceOf(source, part))
    .join("");

/** A cell's content with the pipes its code had to escape. */
const withPipes = (inlines: readonly Inline[]): readonly Inline[] =>
  inlines.map((inline) =>
    inline.kind === "code"
      ? { ...inline, text: inline.text.replaceAll("\\|", "|") }
      : "children" in inline
        ? { ...inline, children: withPipes(inline.children) }
        : inline,
  );

/** A table's row, by column: the parser leaves out a cell with nothing in it. */
const cellsOf = (source: Source, row: SyntaxNode, columns: number): readonly (readonly Inline[])[] => {
  const cells: (readonly Inline[])[] = Array.from({ length: columns }, () => []);
  let column = 0;
  for (const [index, part] of childrenOf(row).entries()) {
    if (part.name === "TableDelimiter") column += index === 0 ? 0 : 1;
    else if (part.name === "TableCell" && column < columns)
      cells[column] = withPipes(trimmed(inlinesIn(source, part, part.from, part.to)));
  }
  return cells;
};

const alignmentOf = (cell: string): ColumnAlignment => {
  const [left, right] = [cell.startsWith(":"), cell.endsWith(":")];
  return left && right ? "center" : right ? "right" : left ? "left" : undefined;
};

const tableOf = (source: Source, node: SyntaxNode): BlockContent => {
  const delimiter = node.getChild("TableDelimiter");
  const align =
    delimiter === null
      ? []
      : sliceOf(source, delimiter)
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((cell) => alignmentOf(cell.trim()));
  const header = node.getChild("TableHeader");
  return {
    kind: "table",
    align,
    header: header === null ? [] : cellsOf(source, header, align.length),
    rows: node.getChildren("TableRow").map((row) => cellsOf(source, row, align.length)),
  };
};

const itemOf = (source: Source, node: SyntaxNode): ListItem => {
  const marker = node.getChild("Task")?.getChild("TaskMarker") ?? null;
  const children = blocksIn(source, node);
  return marker === null ? { children } : { done: /x/i.test(sliceOf(source, marker)), children };
};

const listOf = (source: Source, node: SyntaxNode): BlockContent => {
  const items = node.getChildren("ListItem");
  // A blank line between two items, or between two blocks of one.
  const parts = items.flatMap((item) => childrenOf(item));
  const loose = parts.some(
    (part, index) =>
      index > 0 && /\n[ \t>]*\n/.test(source.text.slice(parts[index - 1]?.to ?? part.from, part.from)),
  );
  const number =
    node.name === "OrderedList" ? Number.parseInt(sliceOf(source, items[0] ?? node), 10) : Number.NaN;
  return {
    kind: "list",
    ...(Number.isNaN(number) ? {} : { start: number }),
    tight: !loose,
    items: items.map((item) => itemOf(source, item)),
  };
};

const blockOf = (source: Source, node: SyntaxNode): readonly BlockContent[] => {
  const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
  if (heading !== null) {
    // The line under a heading is not its text, nor is a quote's mark before that line.
    const underline = node.name.startsWith("Setext") ? node.getChild("HeaderMark") : null;
    const written = source.text.slice(node.from, underline?.from ?? node.to);
    const to = node.from + (underline === null ? written : written.replace(/\n[ \t>]*$/, "")).length;
    const children = trimmed(inlinesIn(source, node, node.from, to));
    return [{ kind: "heading", level: Number(heading[1]), slug: slugOf(plainText(children)), children }];
  }
  switch (node.name) {
    case "Paragraph":
      return [paragraphOf(source, node)];
    case "Task":
      return [paragraphOf(source, node, node.getChild("TaskMarker")?.to)];
    case "FencedCode": {
      const info = node.getChild("CodeInfo");
      const language = info === null ? "" : (/^\S*/.exec(sliceOf(source, info))?.[0] ?? "");
      return [{ kind: "code", language, text: codeOf(source, node) }];
    }
    case "CodeBlock":
      return [{ kind: "code", language: "", text: codeOf(source, node) }];
    case "Blockquote":
      return [{ kind: "quote", children: blocksIn(source, node) }];
    case "BulletList":
    case "OrderedList":
      return [listOf(source, node)];
    case "Table":
      return [tableOf(source, node)];
    case "HorizontalRule":
      return [{ kind: "rule" }];
    case "HTMLBlock":
    case "ProcessingInstructionBlock":
      return [{ kind: "html", text: sliceOf(source, node) }];
    // The marks of a list or a quote, a comment, a reference's definition: nothing to show.
    default:
      return [];
  }
};

const blocksIn = (source: Source, node: SyntaxNode): readonly Block[] =>
  childrenOf(node).flatMap((child) =>
    blockOf(source, child).map((block) => ({ ...block, line: source.lineAt(child.from) })),
  );

/** A heading's name in a link, as GitHub makes it: `## Files, and more` is `#files-and-more`. */
const slugOf = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

/** Headings of one name told apart, as GitHub does: the second is `#name-1`. In quotes and lists
 * too, in the order they are read. */
const withUniqueSlugs = (document: readonly Block[]): readonly Block[] => {
  const seen = new Map<string, number>();
  const told = (blocks: readonly Block[]): readonly Block[] =>
    blocks.map((block) => {
      switch (block.kind) {
        case "heading": {
          const count = seen.get(block.slug) ?? 0;
          seen.set(block.slug, count + 1);
          return count === 0 ? block : { ...block, slug: `${block.slug}-${count}` };
        }
        case "quote":
          return { ...block, children: told(block.children) };
        case "list":
          return {
            ...block,
            items: block.items.map((item) => ({ ...item, children: told(item.children) })),
          };
        default:
          return block;
      }
    });
  return told(document);
};

/** Which line a position of a text is on, when the text's first line is the document's `first`. */
const linesOf = (text: string, first: number): ((position: number) => number) => {
  const starts = [0, ...Array.from(text.matchAll(/\n/g), (end) => end.index + 1)];
  return (position) => {
    let [low, high] = [0, starts.length];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if ((starts[middle] ?? 0) <= position) low = middle;
      else high = middle;
    }
    return first + low;
  };
};

/** The settings above a document, as written: shown also when they are not valid YAML. */
const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** Read a Markdown document. Total: any text is a document. */
export const readMarkdown = (document: string): readonly Block[] => {
  const settings = FRONTMATTER.exec(document);
  const text = (settings === null ? document : document.slice(settings[0].length)).replace(/\r\n?/g, "\n");
  const top = markdownLanguage.parser.parse(text).topNode;
  const lineAt = linesOf(text, 1 + (settings?.[0].match(/\n/g)?.length ?? 0));
  const blocks = withUniqueSlugs(blocksIn({ text, references: referencesOf(text, top), lineAt }, top));
  const above = settings?.[1] ?? "";
  return above.trim() === "" ? blocks : [{ kind: "frontmatter", text: above, line: 1 }, ...blocks];
};

/** Where a link in a document leads: out to the web, to a heading of the document, to a file
 * beside it, or nowhere the page goes (any other scheme, `javascript:` among them). */
export type LinkTarget =
  | { readonly kind: "web"; readonly url: string }
  | { readonly kind: "heading"; readonly slug: string }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "none" };

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Read a link's address in the document at `from`, a path from the root its files are under. */
export const linkTarget = (href: string, from = ""): LinkTarget => {
  if (/^(?:https?|mailto):/i.test(href)) return { kind: "web", url: href };
  if (href.startsWith("//")) return { kind: "web", url: `https:${href}` };
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { kind: "none" };
  if (href.startsWith("#")) return { kind: "heading", slug: decoded(href.slice(1)).toLowerCase() };
  const path = decoded(href.replace(/[?#].*$/s, ""));
  const steps = [...(path.startsWith("/") ? [] : from.split("/").slice(0, -1)), ...path.split("/")];
  const walked: string[] = [];
  for (const step of steps) {
    if (step === "" || step === ".") continue;
    if (step !== "..") walked.push(step);
    // Above the root there is no file to open.
    else if (walked.pop() === undefined) return { kind: "none" };
  }
  return path === "" || walked.length === 0 ? { kind: "none" } : { kind: "file", path: walked.join("/") };
};
