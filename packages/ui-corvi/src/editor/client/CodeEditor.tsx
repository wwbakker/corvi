import { type JSX, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentLess, insertTab } from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import {
  EditorView,
  crosshairCursor,
  highlightActiveLine,
  highlightSpecialChars,
  highlightTrailingWhitespace,
  keymap,
  placeholder as placeholderExtension,
  rectangularSelection,
  scrollPastEnd,
} from "@codemirror/view";
import { editorChrome, markdownHighlighting } from "./theme.ts";
import { markdownSource } from "./languages.ts";
import { scrollOf, seeScroll, type DocumentKey } from "../../app-root/remember.ts";

/** Read-only is a prop that changes (a finished change's plan is a record), so it lives in a
 * compartment the view can be reconfigured through. */
const readOnlyCompartment = new Compartment();

/** The grammar is a prop that changes too: the file browser keeps one editor and opens another
 * file in it. */
const languageCompartment = new Compartment();

/** A caller's own extensions change too: a file kind's completion learns the server's harnesses
 * after the editor opens. */
const extensionsCompartment = new Compartment();

/** No extensions, one value for every render, so the reconfiguring effect runs only on a change. */
const NO_EXTENSIONS: readonly Extension[] = [];

/** Tab inserts a tab and Shift-Tab takes one out, consuming the keystroke instead of moving to
 * the next control. Read-only text has nothing to insert, so the keystroke falls through to the
 * browser — the record is still left by keyboard. The way out of an editable editor is the
 * platform's own: Escape arms tab-focus mode for two seconds (`@codemirror/view`), in which the
 * next Tab moves on instead of indenting. */
const tabKeys = (view: EditorView): boolean => (view.state.readOnly ? false : insertTab(view));
const shiftTabKeys = (view: EditorView): boolean => (view.state.readOnly ? false : indentLess(view));

/** A caller's grip on the editor's keyboard, filled while the editor is on the page: a page that
 * opens on the document takes the keyboard with it. */
export type MarkdownEditorKeyboard = {
  /** Take the keyboard, leaving the caret where it is. */
  readonly focus: () => void;
};

/** Whether an element takes what is typed: a text field, a picker, or another editor — not a
 * button, a checkbox or a read-only field, which a click leaves focused without anything being
 * typed there. */
const isTextEntry = (element: HTMLElement): boolean =>
  element.isContentEditable ||
  element.matches("select:not(:disabled), textarea:not(:disabled):not([readonly])") ||
  (element instanceof HTMLInputElement &&
    !element.disabled &&
    !element.readOnly &&
    !["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"].includes(
      element.type,
    ));

/**
 * The Markdown source editor the plan, the notes and the wizard's description are written in: a
 * CodeMirror 6 view with the Markdown grammar, syntax coloring (theme.ts), and the monospace
 * face of a source file. Every character of the markup stays visible and editable — this colors
 * the source, it does not render it.
 *
 * The view owns the document while it is being typed in; an external `value` is applied only
 * when it differs from the document, so a late load cannot jump the caret out of a sentence.
 * Callers keep their own save contract (load, debounce, flush): this only reports edits and
 * focus loss. Where the caret is comes out too (`onCaret`), for callers that read the document
 * as they go — the script and prompt editors follow their fields with it. Home and End move between line
 * edges, which is what `@codemirror/commands`'
 * standard keymap binds on every platform — the behavior the notes widget used to implement
 * by hand.
 */
export function MarkdownEditor(props: Omit<CodeEditorProps, "language">): JSX.Element {
  return <CodeEditor {...props} />;
}

type CodeEditorProps = Parameters<typeof CodeEditor>[0];

/**
 * The same source editor over any grammar: the file browser's, which opens a checkout's source
 * files in it. Everything but the grammar — the save contract, the keys, the theme — is the
 * Markdown editor's, because this is that editor; `language` absent is Markdown.
 */
export function CodeEditor({
  language,
  value,
  onChange,
  readOnly = false,
  placeholder,
  rows = 16,
  minRows,
  fill = false,
  onBlur,
  onCaret,
  remember,
  keyboardRef,
  initialFocus,
  extensions = NO_EXTENSIONS,
}: {
  /** The grammar to color the document with; Markdown when absent, and none at all for a
   * language the bundle does not carry (an empty array). */
  language?: Extension;
  /** The document; applied whenever it differs from what the editor holds. */
  value: string;
  /** Every edit, as the whole document. */
  onChange: (value: string) => void;
  /** A finished change's plan is a record: readable, not editable. */
  readOnly?: boolean;
  placeholder?: string;
  /** The height the editor opens at, in text lines; long documents scroll inside it. The box's
   * corner drags it taller. With `minRows`, the most it grows to. */
  rows?: number;
  /** Size the box to the document instead: at least this many text lines (at most `rows`),
   * growing with each line up to `rows`, then scrolling inside. The corner still drags it, past
   * `rows` too: a height you set by hand stays. `fill` overrides it. */
  minRows?: number;
  /** Take the container's height instead of a rows-sized one: a tab that hands the editor its
   * whole frame. */
  fill?: boolean;
  /** The editor lost focus: a card flushes its pending save here. */
  onBlur?: () => void;
  /** The caret moved to another line: its 1-based number, as the document is edited or the
   * caret travels. The caret is on line 1 until it moves, which is not reported. */
  onCaret?: (line: number) => void;
  /** Come back to this document where you left it: the key its scroll position is remembered
   * under (app-root/remember.ts — remembered while the page lives, forgotten by a restart). */
  remember?: DocumentKey;
  /** Filled while the editor is mounted, for a page that opens on it (the wizard's new idea). */
  keyboardRef?: RefObject<MarkdownEditorKeyboard | null>;
  /** Where the keyboard goes when the editor arrives: that selection, and the keyboard with it.
   * Taken once per view — React's development remount builds a new view and takes it again — and
   * never after that, so a writer's caret stays theirs. */
  initialFocus?: { readonly from: number; readonly to?: number };
  /** More for this editor: a file kind's frontmatter completion and lint (`frontmatterFields.ts`).
   * Reconfigured when it changes (keep it the same value across renders when it does not). */
  extensions?: readonly Extension[];
}): JSX.Element {
  const host = useRef<HTMLDivElement | null>(null);
  /** Sized to the document (`minRows`), unless the container hands it its height (`fill`). */
  const grows = minRows !== undefined && !fill;
  const editor = useRef<EditorView | null>(null);
  // Read by the view's long-lived callbacks, which must not close over a stale render's handlers.
  const events = useRef({ onChange, onBlur, onCaret });
  // The line last reported, so a caret travelling inside one line is no news.
  const caretLine = useRef(1);
  // Set while an external `value` is applied to the document: that dispatch is this component
  // writing, not a person typing, and reporting it would mark a just-loaded document unsaved —
  // and, in the save contract, "being typed in".
  const applying = useRef(false);
  // Which key's scroll is being remembered now — the prop may follow the document to another
  // change while the view lives — and which view has taken that key's position: the view is
  // rebuilt around the same document (React re-runs the creating effect), and the rebuilt one
  // must restore again and settle again before its scroll is worth recording. Keyed by the
  // view, not by the component, so a rebuilt view is a fresh subject.
  const memory = useRef(remember);
  memory.current = remember;
  const restored = useRef<{ view: EditorView; key: string } | null>(null);
  const settled = useRef<{ view: EditorView; key: string } | null>(null);
  // Whether the caret is the writer's: they typed, or put it somewhere in text. `initialFocus`
  // leaves such a caret where it is.
  const caretIsWriters = useRef(false);
  // Record where the reader is in this key's document. A view still filling with text, or one
  // already taken off the page, records nothing: only a settled, attached view's place is worth
  // remembering.
  const rememberScroll = (view: EditorView): void => {
    const key = memory.current;
    if (
      key !== undefined &&
      view.scrollDOM.isConnected &&
      settled.current?.view === view &&
      settled.current.key === key
    ) {
      seeScroll(key, view.scrollSnapshot());
    }
  };
  useEffect(() => {
    events.current = { onChange, onBlur, onCaret };
  });

  useEffect(() => {
    if (!host.current) return;
    caretIsWriters.current = false;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: "",
        extensions: [
          history(),
          // The affordances a source editor has, none of them new weight: a heading's section or
          // a table folds at its gutter mark; Ctrl-F finds and replaces and Ctrl-D selects the
          // next occurrence (the panel opens at the bottom, under the plan's floating toolbar);
          // brackets close and match; the caret's line is lit and the characters you cannot see
          // — tabs, control characters, trailing spaces — are drawn.
          codeFolding(),
          foldGutter(),
          search(),
          highlightSelectionMatches(),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          highlightSpecialChars(),
          highlightTrailingWhitespace(),
          rectangularSelection(),
          crosshairCursor(),
          // Padding as tall as the editor under the last line, so any line can scroll to the top.
          // Not in a box sized to its text: the padding would grow the box, and the box the
          // padding, up to the cap (@codemirror/view's own note on `scrollPastEnd`).
          ...(grows ? [] : [scrollPastEnd()]),
          // Tab inserts a literal tab character (a selection indents by the same unit), and the
          // keystroke is consumed — Escape-then-Tab is what moves focus out.
          indentUnit.of("\t"),
          keymap.of([
            { key: "Tab", run: tabKeys, shift: shiftTabKeys },
            ...closeBracketsKeymap,
            ...searchKeymap,
            ...foldKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.lineWrapping,
          languageCompartment.of(language ?? markdownSource),
          syntaxHighlighting(markdownHighlighting),
          editorChrome,
          extensionsCompartment.of([...extensions]),
          placeholder === undefined ? [] : placeholderExtension(placeholder),
          readOnlyCompartment.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          EditorView.updateListener.of((update) => {
            // A writer's place: what they typed, or where they put the caret in a document that has
            // text. A click or focus in an empty document leaves no place to keep — its caret is at 0
            // whatever happens — so a seed landing after it may still take the selection.
            if (
              !applying.current &&
              (update.docChanged ||
                ((update.selectionSet || update.focusChanged) && update.startState.doc.length > 0))
            ) {
              caretIsWriters.current = true;
            }
            if (update.docChanged && !applying.current) {
              events.current.onChange(update.state.doc.toString());
            }
            if (update.selectionSet || update.docChanged) {
              const line = update.state.doc.lineAt(update.state.selection.main.head).number;
              if (line !== caretLine.current) {
                caretLine.current = line;
                events.current.onCaret?.(line);
              }
            }
          }),
          EditorView.domEventHandlers({
            blur: () => {
              events.current.onBlur?.();
              return false;
            },
          }),
        ],
      }),
    });
    editor.current = view;
    // Where the reader was, in the remembered document (remember.ts): recorded as the view
    // scrolls and once more as it leaves (below), and restored on arrival.
    const saveScroll = (): void => rememberScroll(view);
    view.scrollDOM.addEventListener("scroll", saveScroll);
    return () => {
      view.scrollDOM.removeEventListener("scroll", saveScroll);
      view.destroy();
      editor.current = null;
    };
    // Mount once: prop changes are applied below, to the view that exists.
  }, []);

  // The place the reader leaves from is where they are as the editor goes, not only what the last
  // scroll event saw: a layout cleanup runs while the scroller is still on the page (a passive
  // one finds it detached, reading zero).
  useLayoutEffect(
    () => () => {
      if (editor.current) rememberScroll(editor.current);
    },
    [],
  );

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    if (view.state.doc.toString() !== value) {
      applying.current = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
      applying.current = false;
    }
    // Where this key's reader left it comes back as a scroll snapshot: the view scrolls to the
    // remembered line once it has measured it, so heights still estimated elsewhere cannot move
    // it. Not into an empty document — the text still loading — which would spend the place on
    // nothing. A document nothing is remembered of keeps whatever scroll it has. The next
    // measurement is when the view settles on the key and its scroll starts being recorded. Once
    // per view and key: the key may follow the editor to another change while the view lives.
    const key = remember;
    if (
      key !== undefined &&
      view.state.doc.length > 0 &&
      (restored.current?.view !== view || restored.current.key !== key)
    ) {
      restored.current = { view, key };
      const place = scrollOf(key);
      if (place !== undefined) view.dispatch({ effects: place });
      view.requestMeasure({
        read: () => undefined,
        write: () => {
          settled.current = { view, key };
        },
      });
    }
  }, [value, remember]);

  useEffect(() => {
    editor.current?.dispatch({ effects: languageCompartment.reconfigure(language ?? markdownSource) });
  }, [language]);

  useEffect(() => {
    editor.current?.dispatch({ effects: extensionsCompartment.reconfigure([...extensions]) });
  }, [extensions]);

  useEffect(() => {
    editor.current?.dispatch({
      effects: readOnlyCompartment.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  // The keyboard a caller can take, for the page's own key: the view keeps its own caret, so
  // focusing it is enough.
  useEffect(() => {
    const view = editor.current;
    if (view === null || keyboardRef === undefined) return;
    const keyboard: MarkdownEditorKeyboard = { focus: () => view.focus() };
    keyboardRef.current = keyboard;
    return () => {
      if (keyboardRef.current === keyboard) keyboardRef.current = null;
    };
  }, [keyboardRef]);

  // The selection the page opens on, applied to the view that is there: a clamp, because the
  // positions come from a render whose document may already have been replaced (a template
  // arriving, a save landing). Once per view — a development remount is a new view — so the
  // caret is the writer's from the first keystroke on.
  const focusedView = useRef<EditorView | null>(null);
  useEffect(() => {
    const view = editor.current;
    if (view === null || initialFocus === undefined || focusedView.current === view) return;
    focusedView.current = view;
    // A writer who already typed, or placed the caret in text, while an async seed was in flight
    // owns their caret: applying initialFocus now would yank it back to the heading mid-sentence.
    // One who only clicked into the empty document has no place yet: left there, the seed is
    // inserted after their caret and what they type goes in front of the template.
    if (caretIsWriters.current) return;
    const length = view.state.doc.length;
    const anchor = Math.max(0, Math.min(initialFocus.from, length));
    const head = initialFocus.to === undefined ? anchor : Math.max(anchor, Math.min(initialFocus.to, length));
    view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
    // The keyboard is another matter: a field the writer went on to (the change id, a step's
    // picker) keeps it, and what is being typed there. The selection is set all the same, so
    // coming back to the plan lands on the heading. A button that only opened the page (the
    // column's New) is not such a field.
    const active = view.dom.ownerDocument.activeElement;
    if (active instanceof HTMLElement && !view.dom.contains(active) && isTextEntry(active)) return;
    view.focus();
  }, [initialFocus]);

  // The resize corner is the only thing that sets the grown box's `height`: once it has, the
  // height is yours, and the cap goes so the drag can carry on past it. React leaves the inline
  // max-height alone after that, because the prop it renders from does not change.
  useEffect(() => {
    const box = host.current;
    if (!grows || box === null) return;
    const watch = new MutationObserver(() => {
      if (box.style.height !== "" && box.style.maxHeight !== "none") box.style.maxHeight = "none";
    });
    watch.observe(box, { attributes: true, attributeFilter: ["style"] });
    return () => watch.disconnect();
  }, [grows]);

  const linesHigh = (lines: number): string => `calc(${lines} * 1.5em + 18px)`;
  const sizing = fill ? "fill" : grows ? "grow" : "rows";
  return (
    <div
      className={sizing === "rows" ? "md-editor" : `md-editor ${sizing}`}
      ref={host}
      style={
        sizing === "fill"
          ? undefined
          : sizing === "grow"
            ? { minHeight: linesHigh(Math.min(minRows ?? rows, rows)), maxHeight: linesHigh(rows) }
            : { height: linesHigh(rows) }
      }
    />
  );
}
