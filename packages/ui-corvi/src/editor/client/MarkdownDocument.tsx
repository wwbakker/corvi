/**
 * A Markdown document that is opened to be read as well as written: its source in the editor, or
 * the document as it reads (`MarkdownView.tsx`), by the Edit | View switch its page puts in its
 * own chrome. Both show one draft the page holds, so switching loses nothing.
 */
import { type ComponentProps, type JSX, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { getPref, setPref } from "../../app-root/prefs.ts";
import { MarkdownEditor, type MarkdownEditorKeyboard } from "./CodeEditor.tsx";
import { type LinkedFiles, MarkdownView } from "./MarkdownView.tsx";

export type MarkdownMode = "edit" | "view";

/** The cookie pref that remembers the mode last chosen, across documents. Edit until View has
 * been chosen. */
const MODE_PREF = "corvi:markdown-mode";

export type MarkdownModeChoice = {
  readonly mode: MarkdownMode;
  readonly choose: (mode: MarkdownMode) => void;
};

/** The mode a page's document is in. `onLeaveEdit` is the page's save, for one that saves as it is
 * typed: the editor that goes does not report losing the focus. */
export const useMarkdownMode = (onLeaveEdit?: () => void): MarkdownModeChoice => {
  const [mode, setMode] = useState<MarkdownMode>(() => (getPref(MODE_PREF) === "view" ? "view" : "edit"));
  return {
    mode,
    choose: (next) => {
      if (next === mode) return;
      if (mode === "edit") onLeaveEdit?.();
      setMode(next);
      setPref(MODE_PREF, next);
    },
  };
};

/** The switch between the two, for the page's own chrome. */
export function MarkdownModeSwitch({ mode, choose }: MarkdownModeChoice): JSX.Element {
  return (
    <span className="view-switch" role="group" aria-label="document mode">
      <button
        type="button"
        title="edit the Markdown source (Ctrl/Cmd+E switches)"
        aria-pressed={mode === "edit"}
        onClick={() => choose("edit")}
      >
        Edit
      </button>
      <button
        type="button"
        title="read the document (Ctrl/Cmd+E switches)"
        aria-pressed={mode === "view"}
        onClick={() => choose("view")}
      >
        View
      </button>
    </span>
  );
}

/** Ctrl+E, or Cmd+E on a Mac, where Ctrl+E is the end of the line. */
const isModeChord = (event: KeyboardEvent): boolean => {
  const mac = /Mac/.test(navigator.platform);
  return (
    event.key.toLowerCase() === "e" &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.altKey &&
    !event.shiftKey
  );
};

/** Takes the keyboard into the document when it arrives in a mode the chord chose. Mounted with the
 * mode, beside what it shows, so a remount (React's development one) takes it again. */
function FollowKeyboard({ follow }: { readonly follow: () => void }): null {
  useEffect(() => follow(), []);
  return null;
}

export function MarkdownDocument({
  mode,
  choose,
  files,
  ...editor
}: MarkdownModeChoice & { readonly files?: LinkedFiles } & Omit<
    ComponentProps<typeof MarkdownEditor>,
    "fill" | "rows" | "minRows" | "keyboardRef"
  >): JSX.Element {
  const frame = useRef<HTMLDivElement | null>(null);
  const keyboard = useRef<MarkdownEditorKeyboard | null>(null);
  // The mode the chord last went to: whoever switched from the keyboard goes on with it there.
  const chorded = useRef<MarkdownMode | null>(null);
  const follow = (): void => {
    // The switch's buttons chose this mode: they keep the keyboard, now and the next time.
    if (chorded.current !== mode) {
      chorded.current = null;
      return;
    }
    if (mode === "edit") keyboard.current?.focus();
    else frame.current?.querySelector<HTMLElement>(".markdown-view")?.focus();
    // A read-only editor takes no focus, and the chord back needs it somewhere in here.
    if (!frame.current?.contains(document.activeElement)) frame.current?.focus();
  };
  return (
    <div
      className="markdown-document"
      ref={frame}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (!isModeChord(event)) return;
        event.preventDefault();
        const next = mode === "edit" ? "view" : "edit";
        chorded.current = next;
        choose(next);
      }}
    >
      {mode === "edit" ? (
        <MarkdownEditor {...editor} fill keyboardRef={keyboard} />
      ) : (
        <MarkdownView
          value={editor.value}
          {...(editor.placeholder === undefined ? {} : { placeholder: editor.placeholder })}
          {...(editor.remember === undefined ? {} : { remember: editor.remember })}
          {...(files === undefined ? {} : { files })}
        />
      )}
      <FollowKeyboard key={mode} follow={follow} />
    </div>
  );
}
