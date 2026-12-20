/** A design principle or decision, edited where its place in the tree shows: the tree of every
 * principle and decision the file sees on the left (put away or sized by its edge, filtered, the
 * open node's ancestors lit, a decision's parents on a line under its name), and the open node's
 * card on the right — its summary, what it follows from and why, its context and its body — or its raw text.
 *
 * The tree reads the files the open one sees (`useConfigFilesSeen`), with the open one as it is
 * being typed, and builds the same graph the server checks (`@corvi/principles/graph`). Choosing a
 * node opens it through the host (`onOpen`); "Add child decision" writes a new decision that
 * follows from the open node, and opens it.
 *
 * Keys: in the tree, ↑/↓ move, ← collapses (or goes to the parent), → expands (or goes to the first
 * child), Enter opens; `/` filters and Escape goes back to the tree. */
import {
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { writeBody, writeField } from "@corvi/markdown/fields";
import { nameOf, type ScopedFileInput } from "@corvi/markdown/scoped";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import {
  buildPrincipleGraph,
  scopedResolver,
  type GraphNode,
  type PrincipleGraph,
} from "@corvi/principles/graph";
import {
  decisionFields,
  isoDate,
  parsePrincipleFile,
  principleFields,
  type PrincipleKind,
  type PrincipleLink,
} from "@corvi/principles/model";
import type { FormProps } from "../app-root/ui/FileEditor.tsx";
import { FieldDocs } from "../app-root/ui/FieldDocs.tsx";
import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { MarkdownEditor } from "../editor/client/CodeEditor.tsx";
import { CollapseButton, CollapsedRail, useCollapsiblePane } from "../app-root/ui/CollapsiblePane.tsx";
import { ResizeHandle, useResizeEdge } from "../app-root/ui/ResizeEdge.tsx";
import { DecisionIcon, PrincipleIcon } from "../app-root/ui/icons.tsx";
import {
  editorFileOf,
  newFilePath,
  useConfigFilesSeen,
  type ConfigEditorFile,
} from "../config-files/configFiles.ts";
import type { ConfigEditorProps } from "../config-files/editors.tsx";

/** The tree's width, and whether it is put away: one for every file, kept like the Files tab's. */
const TREE_WIDTH_KEY = "corvi:principles-tree-width";
const TREE_PANE_KEY = "corvi:principles-tree";
const TREE_DEFAULT = 300;
const TREE_MIN = 220;
const TREE_NAME = "the principles and decisions";

/** What the editor keeps beside a tree dragged as wide as it goes, and the gap between the columns:
 * the stylesheet's `.principles-tree` holds a stored width to the same. */
const EDITOR_MIN = 280;
const COLUMN_GAP = 16;

/** A file of the tree, as the resolver reads it, with the file the host opens. */
type TreeFile = ScopedFileInput & { readonly editor: ConfigEditorFile; readonly kind: PrincipleKind };
type Node = GraphNode<TreeFile>;

const kindOf = (file: ConfigEditorFile): PrincipleKind =>
  file.type === "principle" ? "principle" : "decision";

const treeFileOf = (file: ConfigEditorFile): TreeFile => {
  const origin =
    file.place.source === "repository"
      ? file.place.origin
      : file.place.source === "workspace"
        ? file.place.workspace
        : undefined;
  return {
    id: file.id,
    source: file.place.source,
    ...(origin === undefined ? {} : { origin }),
    editor: file,
    kind: kindOf(file),
  };
};

const sameFile = (one: ConfigEditorFile, other: ConfigEditorFile): boolean =>
  one.place.id === other.place.id && one.path === other.path;

/** The graph of the files the open one sees, the open one as its draft reads — or, while the
 * draft does not read (a required field cleared as it is retyped), as it was saved, so it keeps its
 * place in the tree. */
const graphOf = (
  files: readonly ConfigEditorFile[],
  open: ConfigEditorFile,
  draft: string,
): PrincipleGraph<TreeFile> => {
  const all = files.some((file) => sameFile(file, open)) ? files : [...files, open];
  const nodes = all.flatMap((file): Node[] => {
    const texts = sameFile(file, open) ? [draft, file.text] : [file.text];
    for (const text of texts) {
      const parsed = parsePrincipleFile(text, kindOf(file));
      if ("value" in parsed) return [{ key: file.key, file: treeFileOf(file), node: parsed.value }];
    }
    return [];
  });
  return buildPrincipleGraph(nodes, scopedResolver(nodes), { today: isoDate(new Date()) });
};

/** A row's own id: a principle and a decision of one name in one folder share a key, and are two
 * rows. */
const rowIdOf = (node: Node): string => `${node.node.kind} ${node.key}`;

/** What a reference to `node` says among `nodes`: its name while that names it alone, else its key. */
const referenceTo = (nodes: readonly Node[], node: Node): string => {
  const name = nameOf(node.file.id);
  return nodes.filter((one) => nameOf(one.file.id) === name).length === 1 ? name : node.key;
};

/** The keys of every node `key` follows from, all the way up. */
const ancestorsOf = (graph: PrincipleGraph<TreeFile>, key: string): ReadonlySet<string> => {
  const found = new Set<string>();
  const stack = [key];
  while (stack.length > 0) {
    const next = stack.pop();
    for (const edge of graph.edges) {
      if (edge.child.key !== next || found.has(edge.parent.key)) continue;
      found.add(edge.parent.key);
      stack.push(edge.parent.key);
    }
  }
  return found;
};

/** Where a new child of `parent` goes: beside a decision, in `decisions/` beside a principle. */
const childFolderOf = (parent: ConfigEditorFile): string => {
  const slash = parent.id.lastIndexOf("/");
  const folder = slash === -1 ? "" : `${parent.id.slice(0, slash)}/`;
  return parent.type === "principle" ? `${folder}decisions/` : folder;
};

function PrincipleDocs({
  file,
  highlight,
}: {
  highlight?: string;
  file: EditorFile;
  draft: string;
}): JSX.Element {
  const principle = file.path.endsWith(".principle.md");
  return (
    <FieldDocs
      docs={principle ? principleFields : decisionFields}
      title={principle ? "The design principle file" : "The design decision file"}
      ariaLabel="principle file documentation"
      highlight={highlight}
    />
  );
}

/** The tree of every principle and decision the open file sees. */
function PrincipleTree({
  graph,
  open,
  status,
  onOpen,
  onAddChild,
}: {
  graph: PrincipleGraph<TreeFile>;
  open: ConfigEditorFile;
  status: "loading" | "ready" | "failed";
  onOpen: (file: ConfigEditorFile) => void;
  onAddChild: ((name: string) => Promise<void>) | undefined;
}): JSX.Element {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState("");
  const openId = `${kindOf(open)} ${open.key}`;
  const [focused, setFocused] = useState<string>(openId);
  const [adding, setAdding] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const pane = useCollapsiblePane(TREE_PANE_KEY);
  const navRef = useRef<HTMLElement>(null);
  const edge = useResizeEdge({
    pref: TREE_WIDTH_KEY,
    initial: TREE_DEFAULT,
    min: TREE_MIN,
    side: "left",
    room: () => {
      const columns = navRef.current?.parentElement;
      if (columns === null || columns === undefined) return null;
      const { left, width } = columns.getBoundingClientRect();
      const docs = columns.querySelector<HTMLElement>(":scope > .field-docs");
      const taken = EDITOR_MIN + COLUMN_GAP + (docs === null ? 0 : docs.offsetWidth + COLUMN_GAP);
      return { fixed: left, clamp: (wanted) => Math.max(TREE_MIN, Math.min(wanted, width - taken)) };
    },
  });
  const treeRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  useEffect(() => setFocused(openId), [openId]);
  // The open node in view: again once the other files are read, which moves it.
  useEffect(() => {
    treeRef.current
      ?.querySelector(`[data-key="${CSS.escape(openId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [openId, status, graph.tree.length, pane.collapsed]);

  const lit = useMemo(() => ancestorsOf(graph, open.key), [graph, open.key]);
  const byKey = useMemo(() => new Map(graph.tree.map((row) => [row.node.key, row])), [graph]);
  const query = filter.trim().toLowerCase();
  const visible = useMemo(() => {
    if (query !== "") {
      // What matches, with the rows it sits under, so it still reads as a tree.
      const keep = new Set<string>();
      for (const row of graph.tree) {
        const text = `${nameOf(row.node.file.id)} ${row.node.node.summary}`.toLowerCase();
        if (!text.includes(query)) continue;
        for (let at: string | undefined = row.node.key; at !== undefined; at = byKey.get(at)?.parent)
          keep.add(at);
      }
      return graph.tree.filter((row) => keep.has(row.node.key));
    }
    const hidden = new Set<string>();
    return graph.tree.filter((row) => {
      if (row.parent !== undefined && (hidden.has(row.parent) || collapsed.has(row.parent))) {
        hidden.add(row.node.key);
        return false;
      }
      return true;
    });
  }, [graph, query, collapsed, byKey]);

  const focusRow = (key: string): void => {
    const rows = treeRef.current;
    const row =
      rows?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ??
      rows?.querySelector<HTMLElement>("[data-key]");
    if (row === null || row === undefined) return;
    setFocused(row.dataset["key"] ?? key);
    row.focus();
  };
  // Back to the tree from the filter: once the rows it hid are drawn again.
  const [refocus, setRefocus] = useState<string | null>(null);
  useEffect(() => {
    if (refocus === null) return;
    setRefocus(null);
    focusRow(refocus);
  }, [refocus, visible]);
  const toggle = (key: string, open?: boolean): void =>
    setCollapsed((before) => {
      const next = new Set(before);
      const shut = open === undefined ? !next.has(key) : !open;
      if (shut) next.add(key);
      else next.delete(key);
      return next;
    });
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = visible.findIndex((row) => rowIdOf(row.node) === focused);
    const row = visible[index];
    switch (event.key) {
      case "ArrowDown": {
        const next = visible[Math.min(index + 1, visible.length - 1)];
        if (next !== undefined) focusRow(rowIdOf(next.node));
        break;
      }
      case "ArrowUp": {
        const next = visible[Math.max(index - 1, 0)];
        if (next !== undefined) focusRow(rowIdOf(next.node));
        break;
      }
      case "ArrowLeft":
        if (row === undefined) return;
        if (row.children > 0 && !collapsed.has(row.node.key)) toggle(row.node.key, false);
        else if (row.parent !== undefined) {
          const parent = visible.slice(0, index).findLast((one) => one.node.key === row.parent);
          if (parent !== undefined) focusRow(rowIdOf(parent.node));
        }
        break;
      case "ArrowRight":
        if (row === undefined) return;
        if (row.children > 0 && collapsed.has(row.node.key)) toggle(row.node.key, true);
        else {
          const child = visible[index + 1];
          if (child?.parent === row.node.key) focusRow(rowIdOf(child.node));
        }
        break;
      case "Enter":
        if (row !== undefined) onOpen(row.node.file.editor);
        break;
      case "/":
        filterRef.current?.focus();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const add = (): void => {
    if (adding === null || onAddChild === undefined) return;
    const name = adding.trim();
    if (name === "") return;
    setAddError(null);
    onAddChild(name).then(
      () => setAdding(null),
      (error: unknown) => setAddError(error instanceof Error ? error.message : String(error)),
    );
  };

  if (pane.collapsed) {
    return (
      <nav className="principles-tree collapsed" aria-label="principles and decisions">
        <CollapsedRail pane={pane} name={TREE_NAME} />
      </nav>
    );
  }
  return (
    <>
      <nav
        className="principles-tree"
        aria-label="principles and decisions"
        ref={navRef}
        style={{ "--principles-tree-width": `${edge.width}px` } as CSSProperties}
      >
        <div className="principles-tree-head">
          <div className="principles-filter">
            <input
              ref={filterRef}
              type="search"
              placeholder="Filter  /"
              aria-label="filter principles and decisions"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" && event.key !== "Enter") return;
                event.preventDefault();
                if (event.key === "Escape") {
                  setFilter("");
                  setRefocus(graph.tree.some((row) => rowIdOf(row.node) === focused) ? focused : openId);
                  return;
                }
                focusRow(
                  visible.some((row) => rowIdOf(row.node) === focused)
                    ? focused
                    : visible[0] === undefined
                      ? openId
                      : rowIdOf(visible[0].node),
                );
              }}
            />
            <CollapseButton pane={pane} name={TREE_NAME} />
          </div>
          {onAddChild !== undefined &&
            (adding === null ? (
              <button
                title="a new decision that follows from this one"
                onClick={() => {
                  setAddError(null);
                  setAdding("");
                }}
              >
                Add child decision…
              </button>
            ) : (
              <form
                className="principles-add"
                onSubmit={(event) => {
                  event.preventDefault();
                  add();
                }}
              >
                <input
                  autoFocus
                  aria-label="the new decision's name"
                  placeholder="name, e.g. plain-files"
                  value={adding}
                  onChange={(event) => setAdding(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    setAdding(null);
                    setAddError(null);
                  }}
                />
                <button type="submit">Add</button>
                {addError !== null && <span className="error">{addError}</span>}
              </form>
            ))}
        </div>
        {status === "loading" && <p className="hint">reading…</p>}
        {status === "failed" && <p className="hint">The other principles and decisions could not be read.</p>}
        <div className="principles-rows" role="tree" ref={treeRef} onKeyDown={onKey}>
          {visible.map((row) => {
            const key = row.node.key;
            const isOpen = sameFile(row.node.file.editor, open);
            const shut = collapsed.has(key) && query === "";
            const problems = graph.problems.get(key) ?? [];
            const warnings = graph.warnings.get(key) ?? [];
            const primary = graph.edges.find(
              (edge) => edge.child.key === key && edge.parent.key === row.parent,
            );
            const because = primary?.because;
            // Everything it follows from, the one it sits under first.
            const parents = primary === undefined ? row.also : [primary.parent, ...row.also];
            const Icon = row.node.node.kind === "principle" ? PrincipleIcon : DecisionIcon;
            return (
              <div
                key={rowIdOf(row.node)}
                role="treeitem"
                aria-level={row.depth + 1}
                aria-selected={isOpen}
                {...(row.children > 0 ? { "aria-expanded": !shut } : {})}
                className={`principles-row${isOpen ? " open" : ""}${lit.has(key) ? " ancestor" : ""}${
                  row.node.node.kind === "principle" ? " principle" : ""
                }`}
                style={{ paddingLeft: `${row.depth * 14 + 4}px` }}
              >
                {row.children > 0 && query === "" ? (
                  <button
                    className="principles-twisty"
                    tabIndex={-1}
                    aria-label={shut ? "expand" : "collapse"}
                    onClick={() => toggle(key)}
                  >
                    {shut ? "▸" : "▾"}
                  </button>
                ) : (
                  <span className="principles-twisty" />
                )}
                <span className="principles-icon" aria-hidden="true">
                  <Icon title={row.node.node.kind} />
                </span>
                <div className="principles-lines">
                  <button
                    className="principles-node"
                    data-key={rowIdOf(row.node)}
                    tabIndex={rowIdOf(row.node) === focused ? 0 : -1}
                    onFocus={() => setFocused(rowIdOf(row.node))}
                    onClick={() => onOpen(row.node.file.editor)}
                    title={[
                      row.node.node.summary,
                      because === undefined ? "" : `because: ${because}`,
                      ...problems,
                      ...warnings,
                    ]
                      .filter((line) => line !== "")
                      .join("\n")}
                  >
                    <span className="principles-name">{nameOf(row.node.file.id)}</span>
                    {problems.length > 0 ? (
                      <span className="principles-problem" aria-label={`${problems.length} problems`}>
                        !
                      </span>
                    ) : (
                      warnings.length > 0 && (
                        <span className="principles-warning" aria-label={`${warnings.length} warnings`}>
                          ?
                        </span>
                      )
                    )}
                    <span className="principles-summary">{row.node.node.summary}</span>
                  </button>
                  {parents.length > 0 && (
                    <div className="principles-parents">
                      {parents.map((parent) => (
                        <button
                          key={parent.key}
                          className="principles-parent"
                          tabIndex={-1}
                          title={`follows from ${parent.key}`}
                          onClick={() => onOpen(parent.file.editor)}
                        >
                          ↖ {nameOf(parent.file.id)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </nav>
      <ResizeHandle edge={edge} label="Resize the principles and decisions" />
    </>
  );
}

/** The `from` written in the draft: each entry's id and reason, read loosely so a half-typed one
 * still shows. */
const linksOf = (text: string): readonly PrincipleLink[] => {
  const from = (splitFrontmatter(text)?.fields as { from?: unknown } | undefined)?.from;
  if (!Array.isArray(from)) return [];
  return from.map((entry: unknown) => {
    const link = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    return {
      id: typeof link["id"] === "string" ? link["id"] : "",
      because: typeof link["because"] === "string" ? link["because"] : "",
    };
  });
};

const fieldText = (text: string, name: string): string => {
  const value = (splitFrontmatter(text)?.fields as Record<string, unknown> | undefined)?.[name];
  if (value instanceof Date) return isoDate(value);
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
};

/** The open node's card: its summary, what it follows from and why, its context and its body. */
function PrincipleCard({
  text,
  onText,
  onField,
  kind,
  graph,
  open,
  onOpen,
}: FormProps & {
  kind: PrincipleKind;
  graph: PrincipleGraph<TreeFile>;
  open: ConfigEditorFile;
  onOpen: (file: ConfigEditorFile) => void;
}): JSX.Element {
  const split = splitFrontmatter(text);
  const [body, setBody] = useState(() => split?.body ?? "");
  const readBody = split?.body;
  useEffect(() => {
    if (readBody !== undefined && readBody !== body.trim()) setBody(readBody);
  }, [readBody]);
  if (split === undefined || (split.fields !== null && typeof split.fields !== "object")) {
    return (
      <div className="field-form principles-card">
        <p className="hint">
          The frontmatter does not read. Switch to Text to fix it; the card comes back when it reads.
        </p>
      </div>
    );
  }
  const set = (name: string, value: unknown): void => {
    const next = writeField(text, name, value);
    if (next !== undefined) onText(next);
  };
  const links = linksOf(text);
  const setLinks = (next: readonly PrincipleLink[]): void =>
    set(
      "from",
      next.map((link) => ({ ...link })),
    );
  const self = graph.nodes.find((node) => sameFile(node.file.editor, open));
  const choices = graph.nodes.filter((node) => node !== self);
  const parentOf = (index: number): Node | undefined =>
    graph.edges.find((edge) => edge.child.key === self?.key && edge.index === index)?.parent;
  // What the draft itself gets wrong first: while it does not read, the tree shows it as saved.
  const parsed = parsePrincipleFile(text, kind);
  const problems = [
    ...("reasons" in parsed ? parsed.reasons : []),
    ...(self === undefined ? [] : (graph.problems.get(self.key) ?? [])),
  ];
  const warnings = self === undefined ? [] : (graph.warnings.get(self.key) ?? []);
  const listId = `principles-choices-${open.key}`;
  return (
    <div className="field-form principles-card">
      {problems.length > 0 && (
        <ul className="principles-card-problems" aria-label="what is wrong">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="principles-card-warnings" aria-label="worth a look">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <label className="form-field">
        <span className="name">
          <code>summary</code>
          <span className="summary">one sentence</span>
        </span>
        <input
          value={fieldText(text, "summary")}
          onFocus={() => onField("summary")}
          onChange={(event) => set("summary", event.target.value)}
        />
      </label>
      {kind === "decision" && (
        <fieldset className="form-field principles-from">
          <legend className="name">
            <code>from</code>
            <span className="summary">what this follows from, and why</span>
          </legend>
          <datalist id={listId}>
            {choices.map((node) => (
              <option key={`${node.node.kind} ${node.key}`} value={referenceTo(graph.nodes, node)}>
                {node.node.summary}
              </option>
            ))}
          </datalist>
          {links.map((link, index) => {
            const parent = parentOf(index);
            return (
              <div className="principles-link" key={index}>
                <div className="principles-link-head">
                  <input
                    list={listId}
                    aria-label={`from ${index + 1}: what it follows from`}
                    value={link.id}
                    onFocus={() => onField("from")}
                    onChange={(event) =>
                      setLinks(
                        links.map((one, at) => (at === index ? { ...one, id: event.target.value } : one)),
                      )
                    }
                  />
                  {parent !== undefined ? (
                    <button
                      className="principles-open-parent"
                      title={parent.node.summary}
                      onClick={() => onOpen(parent.file.editor)}
                    >
                      Open {nameOf(parent.file.id)}
                    </button>
                  ) : (
                    <span className="principles-unresolved">names nothing yet</span>
                  )}
                  <button
                    aria-label={`remove from ${index + 1}`}
                    title="remove"
                    onClick={() => setLinks(links.filter((_, at) => at !== index))}
                  >
                    ✕
                  </button>
                </div>
                <textarea
                  rows={2}
                  aria-label={`from ${index + 1}: because`}
                  placeholder="because… why does this follow from it?"
                  value={link.because}
                  onFocus={() => onField("from")}
                  onChange={(event) =>
                    setLinks(
                      links.map((one, at) => (at === index ? { ...one, because: event.target.value } : one)),
                    )
                  }
                />
              </div>
            );
          })}
          <button
            className="principles-add-link"
            onClick={() => setLinks([...links, { id: "", because: "" }])}
          >
            Add what it follows from
          </button>
        </fieldset>
      )}
      <label className="form-field">
        <span className="name">
          <code>context</code>
          <span className="summary">optional: what is true now that leads here</span>
        </span>
        <textarea
          rows={3}
          value={fieldText(text, "context")}
          onFocus={() => onField("context")}
          onChange={(event) => set("context", event.target.value === "" ? undefined : event.target.value)}
        />
      </label>
      {fieldText(text, "context").trim() !== "" && (
        <div className="form-field principles-reviewed">
          <span className="name">
            <code>reviewed</code>
            <span className="summary">when the context was last checked against how things are</span>
          </span>
          <span className="principles-reviewed-row">
            <span className="principles-reviewed-date">{fieldText(text, "reviewed") || "never"}</span>
            <button
              title="the context still holds: set reviewed to today"
              onClick={() => {
                onField("reviewed");
                set("reviewed", isoDate(new Date()));
              }}
            >
              Mark reviewed
            </button>
          </span>
        </div>
      )}
      {kind === "principle" && (
        <label className="form-field">
          <span className="name">
            <code>priority</code>
            <span className="summary">lower wins where principles trade off</span>
          </span>
          <input
            type="number"
            value={fieldText(text, "priority")}
            onFocus={() => onField("priority")}
            onChange={(event) =>
              set("priority", event.target.value === "" ? undefined : Number(event.target.value))
            }
          />
        </label>
      )}
      <div className="form-field body">
        <span className="name">
          <code>body</code>
          <span className="summary">trade-off, and links to the rules</span>
        </span>
        <MarkdownEditor
          rows={10}
          value={body}
          onCaret={() => onField("body")}
          onChange={(value) => {
            setBody(value);
            onField("body");
            onText(writeBody(text, value));
          }}
        />
      </div>
    </div>
  );
}

/** The editor of a `*.principle.md` or `*.decision.md`. */
export function PrinciplesEditor(props: ConfigEditorProps): JSX.Element {
  const { file, draft, onOpen } = props;
  const kind = kindOf(file);
  const seen = useConfigFilesSeen(file.place, ["principle", "decision"]);
  const graph = useMemo(() => graphOf(seen.files, file, draft), [seen.files, file, draft]);
  const addChild =
    file.place.source === "builtin"
      ? undefined
      : async (name: string): Promise<void> => {
          if (!graph.nodes.some((node) => sameFile(node.file.editor, file)))
            throw new Error("this file does not read yet: fix it first");
          const self = graph.nodes.find((node) => sameFile(node.file.editor, file));
          const id = self === undefined ? nameOf(file.id) : referenceTo(graph.nodes, self);
          const path = newFilePath(file.place, "decision", `${childFolderOf(file)}${name}`);
          const text = `---\nsummary: What was decided, in one sentence.\nfrom:\n  - id: ${id}\n    because: Why it follows from ${nameOf(file.id)}.\n---\n`;
          // Made, never replaced: a name already taken is said, and the file there kept.
          await file.place.client.files
            .within(file.place.workspace)
            .create(file.place.root, path, "file", text)
            .catch((error: unknown) => {
              throw (error as { status?: number }).status === 409
                ? new Error(`${path} is already there: choose another name`)
                : error;
            });
          seen.reload();
          onOpen(editorFileOf(file.place, path, text));
        };
  return (
    <FileEditor
      {...props}
      documentName={kind}
      placeholder="YAML frontmatter (summary, from, an optional context), then a short trade-off and links to the rules."
      docsKey="corvi:principles-docs"
      Docs={PrincipleDocs}
      fields={kind === "principle" ? principleFields : decisionFields}
      aside={
        <PrincipleTree graph={graph} open={file} status={seen.status} onOpen={onOpen} onAddChild={addChild} />
      }
      form={(form) => <PrincipleCard {...form} kind={kind} graph={graph} open={file} onOpen={onOpen} />}
    />
  );
}
