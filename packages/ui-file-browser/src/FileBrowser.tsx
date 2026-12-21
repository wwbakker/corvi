/**
 * A file browser over one of several roots: an address bar (the root switcher and the folder the
 * tree starts from), a toolbar, a filter and the tree, driven from the keyboard as fully as from
 * the mouse. It knows nothing about the host: the files come from each root's `FileProvider`, and
 * the host adds to it only through the props below — decorations per row, its own menu entries,
 * "New…" templates per folder, its own icons and its own delete question.
 *
 * The tree's plain keys and the clipboard chords are its own (`keymap.ts`). Everything else is a
 * control the host's keyboard layer can reach: `FileBrowserHandle.controls()` lists them in the
 * order they are laid out, and `menu()` the menu that is open.
 */
import { type JSX, useEffect, useImperativeHandle, useRef, useState } from "react";
import { isWithin } from "./paths.ts";
import type { Clip } from "./operations.ts";
import type { FileProvider, FileRoot } from "./provider.ts";
import { RootView } from "./RootView.tsx";
import type { FileBrowserHandle, FileBrowserProps } from "./types.ts";

export type { EntryKind, FileEntry, FileRoot } from "./provider.ts";
export type {
  BrowserControl,
  Decoration,
  FileBrowserHandle,
  FileBrowserProps,
  FileChange,
  FileTemplate,
  Generation,
  HostMenuItem,
  MarkTone,
  OpenMenu,
} from "./types.ts";

/** A number per provider: a root is its id over its provider, and a new provider is a new root. */
const providerNumbers = new WeakMap<FileProvider, number>();
let nextProvider = 0;
const rootKey = (root: FileRoot): string => {
  let number = providerNumbers.get(root.provider);
  if (number === undefined) {
    number = ++nextProvider;
    providerNumbers.set(root.provider, number);
  }
  return `${number}:${root.id}`;
};

/** The clip once `path` (in the root `key`) is gone: what was inside it leaves the clip. */
const withoutGone = (
  held: { readonly key: string; readonly clip: Clip } | null,
  key: string,
  path: string,
): { readonly key: string; readonly clip: Clip } | null => {
  if (held === null || held.key !== key) return held;
  const entries = held.clip.entries.filter((entry) => !isWithin(entry.path, path));
  if (entries.length === held.clip.entries.length) return held;
  return entries.length === 0 ? null : { key, clip: { ...held.clip, entries } };
};

/** The shell: which root is shown, and the clip, which outlives a visit to another root and
 * pastes only into the one it was taken from. Each root is a `RootView` of its own, remounted when
 * the root (or its provider) changes, so nothing of one root's place reaches another's. */
export function FileBrowser(props: FileBrowserProps): JSX.Element {
  const { roots } = props;
  const firstRoot = roots[0];
  if (firstRoot === undefined) throw new Error("FileBrowser needs at least one root");
  const [ownRoot, setOwnRoot] = useState(firstRoot.id);
  const rootId = props.root ?? ownRoot;
  const root = roots.find((candidate) => candidate.id === rootId) ?? firstRoot;
  const key = rootKey(root);

  const [clip, setClip] = useState<{ readonly key: string; readonly clip: Clip } | null>(null);
  const clipHere = clip !== null && clip.key === key ? clip.clip : null;

  // One handle for the host, made once, answering for the view mounted when it is called: a
  // root switch remounts the view, not the host's handle.
  const view = useRef<FileBrowserHandle>(null);
  useImperativeHandle(
    props.ref,
    (): FileBrowserHandle => ({
      controls: () => view.current?.controls() ?? [],
      menu: () => view.current?.menu() ?? null,
      focusTree: () => view.current?.focusTree(),
    }),
    [],
  );

  /** The person chose the root shown now: its view takes the focus when it comes in, once. */
  const chosen = useRef<string | null>(null);
  useEffect(() => {
    chosen.current = null;
  }, [key]);

  // The host's file as it was when the root changed: it belongs to the root before, so the new
  // root's view does not reveal it. A file the host opens afterwards is news again.
  const selected = props.selected === undefined || props.selected === "" ? null : props.selected;
  const [place, setPlace] = useState({ key, selected, carried: null as string | null });
  const carried = place.key !== key ? place.selected : place.selected !== selected ? null : place.carried;
  if (place.key !== key || place.selected !== selected) setPlace({ key, selected, carried });

  return (
    <RootView
      key={key}
      {...props}
      ref={view}
      root={root}
      clip={clipHere}
      onClip={(next) => setClip(next === null ? null : { key, clip: next })}
      onClipGone={(path) => setClip((held) => withoutGone(held, key, path))}
      onRootChosen={(id) => {
        const next = roots.find((candidate) => candidate.id === id);
        if (next !== undefined) chosen.current = rootKey(next);
        setOwnRoot(id);
        props.onRootChange?.(id);
      }}
      focusOnMount={chosen.current === key}
      carried={carried}
    />
  );
}
