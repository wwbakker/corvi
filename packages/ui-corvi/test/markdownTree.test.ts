import { expect, test } from "bun:test";
import { linkTarget, readMarkdown as read, type Inline } from "../src/editor/client/markdownTree.ts";

/**
 * What the rendered view shows of a document, as the tree it draws. How that looks, and what a link
 * does when pressed, is `markdownView.page.test.ts`.
 */

const text = (value: string): Inline => ({ kind: "text", text: value });
const paragraph = (...children: readonly Inline[]): Record<string, unknown> => ({
  kind: "paragraph",
  children,
});

/** A document's blocks without the lines they start on, which one test of their own pins. */
const readMarkdown = (document: string): readonly Record<string, unknown>[] =>
  JSON.parse(JSON.stringify(read(document), (key, value: unknown) => (key === "line" ? undefined : value)));

test("headings of both forms, without their marks, each with a name of its own", () => {
  expect(readMarkdown("# Files, and *more* #\n\n## Same\n\nSame\n---\n")).toEqual([
    {
      kind: "heading",
      level: 1,
      slug: "files-and-more",
      children: [text("Files, and "), { kind: "emphasis", children: [text("more")] }],
    },
    { kind: "heading", level: 2, slug: "same", children: [text("Same")] },
    { kind: "heading", level: 2, slug: "same-1", children: [text("Same")] },
  ]);
});

test("inline markup nests, and escapes and entities read as what they stand for", () => {
  expect(readMarkdown("a **b *c*** ~~d~~ `` `e` `` H~2~O x^2^ \\*f\\* &amp; &#8212; &unknown;")).toEqual([
    paragraph(
      text("a "),
      { kind: "strong", children: [text("b "), { kind: "emphasis", children: [text("c")] }] },
      text(" "),
      { kind: "strikethrough", children: [text("d")] },
      text(" "),
      { kind: "code", text: "`e`" },
      text(" H"),
      { kind: "subscript", children: [text("2")] },
      text("O x"),
      { kind: "superscript", children: [text("2")] },
      text(" *f* & — &unknown;"),
    ),
  ]);
});

test("a hard break is a break, and a soft one is not", () => {
  expect(readMarkdown("a  \nb\nc<br>d")).toEqual([
    paragraph(text("a"), { kind: "break" }, text("b\nc"), { kind: "break" }, text("d")),
  ]);
});

test("links: written out, by reference, bare, and brackets that name nothing", () => {
  const document = [
    '[a](https://a.test "T") [b][ref] [Ref] <https://c.test> www.d.test me@e.test [0] ![alt *x*](p.png)',
    "",
    "[ref]: <https://r.test>",
  ].join("\n");
  expect(readMarkdown(document)).toEqual([
    paragraph(
      { kind: "link", href: "https://a.test", title: "T", children: [text("a")] },
      text(" "),
      { kind: "link", href: "https://r.test", children: [text("b")] },
      text(" "),
      { kind: "link", href: "https://r.test", children: [text("Ref")] },
      text(" "),
      { kind: "link", href: "https://c.test", children: [text("https://c.test")] },
      text(" "),
      { kind: "link", href: "https://www.d.test", children: [text("www.d.test")] },
      text(" "),
      { kind: "link", href: "mailto:me@e.test", children: [text("me@e.test")] },
      text(" [0] "),
      { kind: "image", src: "p.png", alt: "alt x" },
    ),
  ]);
});

test("lists: tight and loose, numbered from where they start, nested, and tasks", () => {
  expect(readMarkdown("3. a\n4. b\n   - [x] c\n   - [ ] d")).toEqual([
    {
      kind: "list",
      start: 3,
      tight: true,
      items: [
        { children: [paragraph(text("a"))] },
        {
          children: [
            paragraph(text("b")),
            {
              kind: "list",
              tight: true,
              items: [
                { done: true, children: [paragraph(text("c"))] },
                { done: false, children: [paragraph(text("d"))] },
              ],
            },
          ],
        },
      ],
    },
  ]);
  expect(readMarkdown("- a\n\n- b")).toMatchObject([{ kind: "list", tight: false }]);
});

test("a table keeps its columns where a cell is empty", () => {
  expect(readMarkdown("| a | b | c |\n|:--|:-:|--:|\n| 1 |  | `x\\|y` |\n")).toEqual([
    {
      kind: "table",
      align: ["left", "center", "right"],
      header: [[text("a")], [text("b")], [text("c")]],
      rows: [[[text("1")], [], [{ kind: "code", text: "x|y" }]]],
    },
  ]);
});

test("code keeps its lines, in a list and a quote too, and an unclosed fence runs to the end", () => {
  expect(readMarkdown("```ts title\na\n\n  b\n```")).toEqual([
    { kind: "code", language: "ts", text: "a\n\n  b" },
  ]);
  expect(readMarkdown("- x\n\n  ```sh\n  a\n    b\n  ```")).toMatchObject([
    { items: [{ children: [{}, { kind: "code", language: "sh", text: "a\n  b" }] }] },
  ]);
  expect(readMarkdown("> ```\n> a\n> b\n> ```")).toEqual([
    { kind: "quote", children: [{ kind: "code", language: "", text: "a\nb" }] },
  ]);
  expect(readMarkdown("    a\n    b")).toEqual([{ kind: "code", language: "", text: "a\nb" }]);
  expect(readMarkdown("```\na\nb")).toEqual([{ kind: "code", language: "", text: "a\nb" }]);
});

test("a quote's own marks are not its text", () => {
  expect(readMarkdown("> a\n> b\n\n---")).toEqual([
    { kind: "quote", children: [paragraph(text("a\n b"))] },
    { kind: "rule" },
  ]);
});

test("HTML is text, and a comment is not shown", () => {
  expect(readMarkdown("<script>x</script>\n\na <b>c</b><!-- d -->\n\n<!-- e -->")).toEqual([
    { kind: "html", text: "<script>x</script>" },
    paragraph(text("a <b>c</b>")),
  ]);
});

test("frontmatter is its own block, valid or not, and a rule further down is a rule", () => {
  expect(readMarkdown("---\r\na: [\r\n---\r\nx\r\n")).toEqual([
    { kind: "frontmatter", text: "a: [" },
    paragraph(text("x")),
  ]);
  expect(readMarkdown("---\n---\nx")).toEqual([paragraph(text("x"))]);
  expect(readMarkdown("x\n\n---\n\ny\n\n---\n")).toMatchObject([
    { kind: "paragraph" },
    { kind: "rule" },
    { kind: "paragraph" },
    { kind: "rule" },
  ]);
  expect(readMarkdown("")).toEqual([]);
});

test("a link goes to the web, a heading or a file, and never runs a script", () => {
  expect(linkTarget("https://a.test/x")).toEqual({ kind: "web", url: "https://a.test/x" });
  expect(linkTarget("//a.test")).toEqual({ kind: "web", url: "https://a.test" });
  expect(linkTarget("#Some-heading")).toEqual({ kind: "heading", slug: "some-heading" });
  expect(linkTarget("../b%20c.md#part", "docs/guides/a.md")).toEqual({ kind: "file", path: "docs/b c.md" });
  expect(linkTarget("/README.md", "docs/a.md")).toEqual({ kind: "file", path: "README.md" });
  expect(linkTarget("../../x.md", "docs/a.md")).toEqual({ kind: "none" });
  for (const href of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "file:///etc", ""])
    expect(linkTarget(href)).toEqual({ kind: "none" });
});

test("a link leads where it says, whatever address its label holds, and holds no other link", () => {
  const link = (href: string, label: string): Inline => ({ kind: "link", href, children: [text(label)] });
  const only = (document: string): unknown => {
    const [first] = readMarkdown(document);
    return first?.["kind"] === "paragraph" ? first["children"] : first;
  };
  expect(only("[visit https://b.test](https://a.test)")).toEqual([
    link("https://a.test", "visit https://b.test"),
  ]);
  expect(only("[see <https://b.test>](https://a.test)")).toEqual([
    link("https://a.test", "see https://b.test"),
  ]);
  expect(only("[a@b.test](https://a.test)")).toEqual([link("https://a.test", "a@b.test")]);
  expect(only("[see https://b.test][ref]\n\n[ref]: https://a.test")).toEqual([
    link("https://a.test", "see https://b.test"),
  ]);
  expect(only("![see https://b.test](p.png)")).toEqual([
    { kind: "image", src: "p.png", alt: "see https://b.test" },
  ]);
  // A badge is its link's name.
  expect(only("[![CI](badge.svg)](https://a.test)")).toEqual([link("https://a.test", "CI")]);
  expect(only("[![](badge.svg)](https://a.test)")).toEqual([link("https://a.test", "badge.svg")]);
  // Brackets around an address are brackets.
  expect(only("[https://a.test]")).toEqual([text("["), link("https://a.test", "https://a.test"), text("]")]);
  expect(only("[a](< https://a.test >)")).toEqual([link("https://a.test", "a")]);
  expect(only("[a]()\n\n[a]: https://a.test")).toEqual([link("", "a")]);
  expect(only("[a](x\\&amp;y)")).toEqual([link("x&amp;y", "a")]);
});

test("headings in quotes and lists read like any other, with names of their own", () => {
  expect(readMarkdown("# A\n\n> A\n> ===\n\n- # A")).toMatchObject([
    { slug: "a" },
    { children: [{ kind: "heading", slug: "a-1", children: [text("A")] }] },
    { items: [{ children: [{ kind: "heading", slug: "a-2" }] }] },
  ]);
});

test("a pipe escaped in a cell's code is a pipe, inside other markup too", () => {
  expect(readMarkdown("| a |\n|--|\n| **`x\\|y`** |")).toMatchObject([
    { rows: [[[{ kind: "strong", children: [{ kind: "code", text: "x|y" }] }]]] },
  ]);
});

test("a block says which line of the document it starts on, below frontmatter and in lists too", () => {
  const lines: string[] = [];
  JSON.stringify(
    read("---\r\na: 1\r\n---\r\n# A\r\n\r\nb\r\nb\r\n\r\n- c\r\n- d\r\n\r\n  e\r\n> f"),
    (_key, value) => {
      const block = value as { readonly kind?: string; readonly line?: number } | null;
      if (typeof block?.line === "number") lines.push(`${block.kind} ${block.line}`);
      return value as unknown;
    },
  );
  expect(lines).toEqual([
    "frontmatter 1",
    "heading 4",
    "paragraph 6",
    "list 9",
    "paragraph 9",
    "paragraph 10",
    "paragraph 12",
    "quote 13",
    "paragraph 13",
  ]);
});
