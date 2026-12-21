/**
 * A Markdown document that is opened to be read as well as written: its source in the editor, or
 * the document as it reads (`MarkdownView.tsx`), by the Edit | View switch its page puts in its
 * own chrome. Both show one draft the page holds, so switching loses nothing.
 */
import {
  type ComponentProps,
  type JSX,
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { getPref, setPref } from "../../app-root/prefs.ts";
import { MarkdownEditor, type MarkdownEditorKeyboard } from "./CodeEditor.tsx";
import type { DocumentKey } from "../../app-root/remember.ts";
import { type LinkedFiles, MarkdownView, topLineOfView } from "./MarkdownView.tsx";

export type MarkdownMode = "edit" | "view";

/** The cookie pref that remembers the mode last chosen, across documents. Edit until View has
 * been chosen. */
const MODE_PREF = "corvi:markdown-mode";

/** The line a document is at. */
type Place = { readonly document: DocumentKey | undefined; readonly line: number };

/** What carries the reader's place from one mode to the other. It is read as the mode is chosen:
 * by the time the next one is there, the last is off the page. */
export type CarriedPlace = {
  /** Where the document on the page is now; it fills this while it is there. */
  current: (() => Place) | undefined;
  /** Where it was when the mode was last chosen. */
  left: Place | undefined;
};

export const useCarriedPlace = (): CarriedPlace =>
  useRef<CarriedPlace>({ current: undefined, left: undefined }).current;

/** Note where the document is, before another mode takes its place. */
export const leavePlace = (place: CarriedPlace): void => {
  place.left = place.current?.();
};

export type MarkdownModeChoice = {
  readonly mode: MarkdownMode;
  readonly choose: (mode: MarkdownMode) => void;
  readonly place: CarriedPlace;
};

/** The mode a page's document is in. `onLeaveEdit` is the page's save, for one that saves as it is
 * typed: the editor that goes does not report losing the focus. */
export const useMarkdownMode = (onLeaveEdit?: () => void): MarkdownModeChoice => {
  const [mode, setMode] = useState<MarkdownMode>(() => (getPref(MODE_PREF) === "view" ? "view" : "edit"));
  const place = useCarriedPlace();
  return {
    mode,
    place,
    choose: (next) => {
      if (next === mode) return;
      leavePlace(place);
      if (mode === "edit") onLeaveEdit?.();
      setMode(next);
      setPref(MODE_PREF, next);
    },
  };
};

/** The switch between the two, for the page's own chrome. */
export function MarkdownModeSwitch({ mode, choose }: Omit<MarkdownModeChoice, "place">): JSX.Element {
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
  place,
  files,
  ...editor
}: MarkdownModeChoice & { readonly files?: LinkedFiles } & Omit<
    ComponentProps<typeof MarkdownEditor>,
    "fill" | "rows" | "minRows" | "keyboardRef" | "startLine"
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
    else viewed()?.focus();
    // A read-only editor takes no focus, and the chord back needs it somewhere in here.
    if (!frame.current?.contains(document.activeElement)) frame.current?.focus();
  };
  const { remember } = editor;
  const viewed = (): HTMLElement | null => frame.current?.querySelector(".markdown-view") ?? null;
  useLayoutEffect(() => {
    const current = (): Place => {
      const view = viewed();
      return {
        document: remember,
        line: view === null ? (keyboard.current?.topLine() ?? 1) : topLineOfView(view),
      };
    };
    place.current = current;
    return () => {
      if (place.current === current) place.current = undefined;
    };
  }, [place, remember]);
  const came = place.left;
  const start = came === undefined || came.document !== remember ? {} : { startLine: came.line };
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
        <MarkdownEditor {...editor} {...start} fill keyboardRef={keyboard} />
      ) : (
        <MarkdownView
          {...start}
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
