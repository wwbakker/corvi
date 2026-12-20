/** What every source editor can do, whatever its file: shared by the one-text editor
 * (`CodeEditor.tsx`) and the two texts of a comparison side by side
 * (`config-files/SideBySide.tsx`), so a key means the same in both. */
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
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import type { Extension } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  highlightActiveLine,
  highlightSpecialChars,
  highlightTrailingWhitespace,
  keymap,
  rectangularSelection,
} from "@codemirror/view";

import { editorChrome, markdownHighlighting } from "./theme.ts";

/** Tab inserts a tab and Shift-Tab takes one out, consuming the keystroke instead of moving to
 * the next control. Read-only text has nothing to insert, so the keystroke falls through to the
 * browser — the record is still left by keyboard. The way out of an editable editor is the
 * platform's own: Escape arms tab-focus mode for two seconds (`@codemirror/view`), in which the
 * next Tab moves on instead of indenting. */
const tabKeys = (view: EditorView): boolean => (view.state.readOnly ? false : insertTab(view));
const shiftTabKeys = (view: EditorView): boolean => (view.state.readOnly ? false : indentLess(view));

export const sourceEditing = (): readonly Extension[] => [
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
  syntaxHighlighting(markdownHighlighting),
  editorChrome,
];
