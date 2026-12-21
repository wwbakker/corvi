/**
 * A Markdown document as it reads: headings, lists, tables and colored code in place of their
 * marks. Drawn from the document's tree (`markdownTree.ts`) as React elements, so nothing a
 * document holds becomes markup of the page, and nothing it names is fetched: an image is a link.
 */
import {
  type CSSProperties,
  type JSX,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { LanguageDescription } from "@codemirror/language";
import { highlightCode, tagHighlighter } from "@lezer/highlight";
import { type DocumentKey, readingPlaceOf, seeReadingPlace } from "../../app-root/remember.ts";
import { fencedCodeLanguages } from "./languages.ts";
import { type Block, type Inline, linkTarget, readMarkdown } from "./markdownTree.ts";
import { roleStyles, tokenRoles, type TokenRole } from "./theme.ts";

/** The document's own place, and how a file it links to is opened. */
export type LinkedFiles = {
  /** The document's path, which its relative links start from. */
  readonly from: string;
  readonly onOpen: (path: string) => void;
};

/** What a link does here. */
type Links = {
  readonly files: LinkedFiles | undefined;
  readonly toHeading: (slug: string) => void;
};

/** The editor's colors for code, by the name of the role a token plays. */
const roleHighlighter = tagHighlighter([...tokenRoles].map(([tag, role]) => ({ tag, class: role })));

/** A token that plays several roles wears them all; a mark's comes last, as in the editor. */
const styleOf = (roles: string): CSSProperties =>
  roles
    .split(" ")
    .sort((one, other) => Number(one === "mark") - Number(other === "mark"))
    .reduce<CSSProperties>((style, role) => ({ ...style, ...roleStyles[role as TokenRole] }), {});

/** Code in the colors the editor gives its language, or plain in one the page does not carry. */
function Code({ language, text, line }: { language: string; text: string; line: number }): JSX.Element {
  const drawn = useMemo((): ReactNode => {
    const support =
      language === ""
        ? undefined
        : LanguageDescription.matchLanguageName(fencedCodeLanguages, language, false)?.support;
    if (support === undefined) return text;
    const pieces: ReactNode[] = [];
    highlightCode(
      text,
      support.language.parser.parse(text),
      roleHighlighter,
      (piece, roles) =>
        pieces.push(
          roles === "" ? (
            piece
          ) : (
            <span key={pieces.length} style={styleOf(roles)}>
              {piece}
            </span>
          ),
        ),
      () => pieces.push("\n"),
    );
    return pieces;
  }, [language, text]);
  return (
    <pre tabIndex={0} data-line={line}>
      <code>{drawn}</code>
    </pre>
  );
}

function Link({
  href,
  title,
  links,
  children,
}: {
  href: string;
  title?: string;
  links: Links;
  children: ReactNode;
}): JSX.Element {
  const target = linkTarget(href, links.files?.from);
  // A web link is an ordinary one: where it opens is the page's to say (`browser/client/PageLinks.tsx`).
  if (target.kind === "web")
    return (
      <a href={target.url} title={title ?? target.url} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  const { files } = links;
  const follow =
    target.kind === "heading"
      ? () => links.toHeading(target.slug)
      : target.kind === "file" && files !== undefined
        ? () => files.onOpen(target.path)
        : undefined;
  if (follow === undefined) return <span title={title ?? href}>{children}</span>;
  return (
    <button type="button" className="link" title={title ?? href} onClick={follow}>
      {children}
    </button>
  );
}

function Inlines({ of, links }: { of: readonly Inline[]; links: Links }): JSX.Element {
  return (
    <>
      {of.map((inline, index) => (
        <InlineView key={index} inline={inline} links={links} />
      ))}
    </>
  );
}

function InlineView({ inline, links }: { inline: Inline; links: Links }): JSX.Element {
  switch (inline.kind) {
    case "text":
      return <>{inline.text}</>;
    case "code":
      return <code>{inline.text}</code>;
    case "break":
      return <br />;
    case "image":
      return (
        <Link href={inline.src} links={links}>
          {inline.alt === "" ? inline.src : inline.alt}
        </Link>
      );
    case "link":
      return (
        <Link
          href={inline.href}
          links={links}
          {...(inline.title === undefined ? {} : { title: inline.title })}
        >
          <Inlines of={inline.children} links={links} />
        </Link>
      );
    case "strong":
      return (
        <strong>
          <Inlines of={inline.children} links={links} />
        </strong>
      );
    case "emphasis":
      return (
        <em>
          <Inlines of={inline.children} links={links} />
        </em>
      );
    case "strikethrough":
      return (
        <del>
          <Inlines of={inline.children} links={links} />
        </del>
      );
    case "subscript":
      return (
        <sub>
          <Inlines of={inline.children} links={links} />
        </sub>
      );
    case "superscript":
      return (
        <sup>
          <Inlines of={inline.children} links={links} />
        </sup>
      );
  }
}

function Blocks({ of, links }: { of: readonly Block[]; links: Links }): JSX.Element {
  return (
    <>
      {of.map((block, index) => (
        <BlockView key={index} block={block} links={links} />
      ))}
    </>
  );
}

function BlockView({ block, links }: { block: Block; links: Links }): JSX.Element {
  switch (block.kind) {
    case "heading": {
      const Heading = `h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return (
        <Heading data-slug={block.slug} data-line={block.line}>
          <Inlines of={block.children} links={links} />
        </Heading>
      );
    }
    case "paragraph":
      return (
        <p data-line={block.line}>
          <Inlines of={block.children} links={links} />
        </p>
      );
    case "code":
      return <Code language={block.language} text={block.text} line={block.line} />;
    case "frontmatter":
      return (
        <div className="markdown-frontmatter">
          <Code language="yaml" text={block.text} line={block.line} />
        </div>
      );
    case "html":
      return <Code language="html" text={block.text} line={block.line} />;
    case "quote":
      return (
        <blockquote>
          <Blocks of={block.children} links={links} />
        </blockquote>
      );
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index} className={item.done === undefined ? undefined : "task"}>
          {item.done !== undefined && (
            <input type="checkbox" checked={item.done} disabled aria-label={item.done ? "done" : "to do"} />
          )}
          <Blocks of={item.children} links={links} />
        </li>
      ));
      const className = block.tight ? "tight" : undefined;
      return block.start === undefined ? (
        <ul className={className}>{items}</ul>
      ) : (
        <ol className={className} start={block.start}>
          {items}
        </ol>
      );
    }
    case "table":
      return (
        <div className="markdown-table" data-line={block.line}>
          <table>
            <thead>
              <tr>
                {block.header.map((cell, column) => (
                  <th key={column} style={{ textAlign: block.align[column] }}>
                    <Inlines of={cell} links={links} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, column) => (
                    <td key={column} style={{ textAlign: block.align[column] }}>
                      <Inlines of={cell} links={links} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "rule":
      return <hr data-line={block.line} />;
  }
}

type DrawnBlock = { readonly line: number; readonly top: number; readonly bottom: number };

/** The drawn blocks that say which line of the source they start on, in the document's order, each
 * by where it is from the view's top edge. */
const drawnBlocks = (view: HTMLElement): readonly DrawnBlock[] => {
  const edge = view.getBoundingClientRect().top;
  return [...view.querySelectorAll<HTMLElement>("[data-line]")].map((block) => {
    const { top, bottom } = block.getBoundingClientRect();
    return { line: Number(block.dataset["line"]), top: top - edge, bottom: bottom - edge };
  });
};

/** The line of the source at the top of a rendered document: the start of the first block in sight.
 * One whose last pixel is, by rounding, is not. */
export const topLineOfView = (view: HTMLElement): number =>
  drawnBlocks(view).find((block) => block.bottom > 2)?.line ?? 1;

/** How far down a rendered document the block that holds a line of its source is; the first block's
 * is the very top. */
const placeOfLine = (view: HTMLElement, line: number): number => {
  const blocks = drawnBlocks(view);
  const holds = blocks.findLast((block) => block.line <= line);
  return holds === undefined || holds === blocks[0] ? 0 : view.scrollTop + holds.top;
};

/** Keeps how far down a remembered document its reader was, and brings them back to it once its
 * text is there, or to the line they come from (`startLine`). */
const useReadingPlace = (
  view: RefObject<HTMLElement | null>,
  remember: DocumentKey | undefined,
  value: string,
  startLine: number | undefined,
): void => {
  const restored = useRef<DocumentKey | undefined>(undefined);
  useLayoutEffect(() => {
    const element = view.current;
    if (element === null || remember === undefined || value === "" || restored.current === remember) return;
    restored.current = remember;
    element.scrollTop =
      startLine === undefined ? (readingPlaceOf(remember) ?? 0) : placeOfLine(element, startLine);
  }, [remember, value]);
  // Once more as the view goes, while it is still on the page: its last scroll may not have been
  // announced yet.
  const memory = useRef(remember);
  memory.current = remember;
  useLayoutEffect(
    () => () => {
      const [element, key] = [view.current, memory.current];
      if (element !== null && key !== undefined && restored.current === key)
        seeReadingPlace(key, element.scrollTop);
    },
    [],
  );
  useEffect(() => {
    const element = view.current;
    if (element === null || remember === undefined) return;
    const onScroll = (): void => {
      // The scroll of a document still to be placed says nothing about its reader.
      if (restored.current === remember) seeReadingPlace(remember, element.scrollTop);
    };
    element.addEventListener("scroll", onScroll);
    return () => element.removeEventListener("scroll", onScroll);
  }, [remember]);
};

export function MarkdownView({
  value,
  placeholder,
  remember,
  startLine,
  files,
}: {
  /** The document. */
  readonly value: string;
  /** What an empty document says. */
  readonly placeholder?: string;
  /** Come back to this document where you left it, as the editor does. */
  readonly remember?: DocumentKey;
  /** Start a remembered document (`remember`) at this line of the source instead: the reader comes
   * from it. */
  readonly startLine?: number;
  /** Opens the files the document links to; without it such a link is only text. */
  readonly files?: LinkedFiles;
}): JSX.Element {
  const view = useRef<HTMLElement | null>(null);
  const blocks = useMemo(() => readMarkdown(value), [value]);
  useReadingPlace(view, remember, value, startLine);
  const links: Links = {
    files,
    toHeading: (slug) =>
      view.current?.querySelector(`[data-slug="${CSS.escape(slug)}"]`)?.scrollIntoView({ block: "start" }),
  };
  return (
    // Focusable, so the arrows and Page Down scroll it.
    <article className="markdown-view" ref={view} tabIndex={0} aria-label="rendered document">
      {blocks.length === 0 && placeholder !== undefined ? (
        <p className="markdown-empty">{placeholder}</p>
      ) : (
        <Blocks of={blocks} links={links} />
      )}
    </article>
  );
}
