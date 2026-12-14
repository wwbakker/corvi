/**
 * The browser's test page: one `FileBrowser` over two memory roots (a workspace, and a read-only
 * built-in root), with an example of each thing a host adds — a mark, a disabled row, a menu
 * entry and a template. `window.fileBrowserTest` is what the page tests read back: the files the
 * workspace holds, and what the browser told its host.
 *
 *   ?mode=directories   the pickers' mode
 *   ?hostDelete         the host's own delete question, which says yes (`?hostDelete=no`: no).
 *                       It passes the workspace gate as `ask <path>`, so a test can hold it.
 *   ?selected=<path>    the host's open file, revealed
 *   ?expanded=<a,b>     the folders the host remembered open
 *   ?checkPath          the host refuses any path ending in `.lock`, saying `<path> is kept`
 *   ?readOnlyDocs       the folder `docs` decorated read-only (what is in it, only through it),
 *                       and the file `README.md`
 *   ?fixedDocs          the folder `docs` decorated fixed: it stays, what is in it does not
 *   ?picks=<a,b>        in the pickers' mode, only these folders are picks: the rest answer
 *                       `false`, and open instead
 *
 * Every call of either root's provider passes a gate the test can hold and release
 * (`hold("list", "src")`, `release(...)`, `pending()`; see `../gatedProvider.ts`): a race is set
 * up in one order, not timed.
 *
 * `touch()` is the host's polling: a new `generation`. `addFile` changes the files underneath the
 * browser, as another program would, and `failList` makes the next listing of a folder fail once.
 */
import { type JSX, StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Effect } from "effect";
import {
  FileBrowser,
  type Decoration,
  type FileBrowserHandle,
  type FileChange,
} from "../../src/FileBrowser.tsx";
import { memoryProvider } from "../../src/memoryProvider.ts";
import { gate, gated, type GatedOperation } from "../gatedProvider.ts";
import {
  FileOperationError,
  type FileBrowserError,
  type FileEntry,
  type FileProvider,
} from "../../src/provider.ts";

const params = new URLSearchParams(location.search);

const files = memoryProvider({
  files: {
    "README.md": "# Workspace\n",
    "notes.txt": "notes\n",
    "locked.md": "do not touch\n",
    "src/app.ts": "export const app = 1;\n",
    "src/lib/deep.ts": "export const deep = 2;\n",
    "src/lib/util.ts": "export const util = 3;\n",
    "docs/guide.md": "# Guide\n",
    "agents/reviewer.subagent.md": "---\nname: reviewer\n---\n",
  },
  directories: ["empty"],
});
/** Folders whose next listing fails once. */
const failing = new Set<string>();
/** Paths whose next delete dies once (a provider that throws). */
const dying = new Set<string>();
/** Paths whose next delete or move is refused once. */
const refusing = new Set<string>();
const gates = { workspace: gate(), builtin: gate() };
const workspace: FileProvider = gated(
  {
    ...files,
    list: (dir) =>
      failing.delete(dir)
        ? Effect.fail(new FileOperationError({ message: `${dir} could not be read just now.` }))
        : files.list(dir),
    delete: (path) =>
      dying.delete(path)
        ? Effect.die(new Error(`${path}: the disk went away`))
        : refusing.delete(path)
          ? Effect.fail(new FileOperationError({ message: `${path} is locked.` }))
          : files.delete(path),
    move: (from, to) =>
      refusing.delete(from)
        ? Effect.fail(new FileOperationError({ message: `${from} is locked.` }))
        : files.move(from, to),
  },
  gates.workspace,
);
const builtin = gated(
  memoryProvider(
    { files: { "skills/review/SKILL.md": "# Review\n", "setup.script.md": "echo setup\n" } },
    { readOnly: true },
  ),
  gates.builtin,
);

const all = (provider: FileProvider, dir = ""): Effect.Effect<readonly string[], FileBrowserError> =>
  Effect.gen(function* () {
    const entries = yield* provider.list(dir);
    const below = yield* Effect.forEach(entries, (entry) =>
      entry.kind === "directory"
        ? Effect.map(all(provider, entry.path), (paths) => [`${entry.path}/`, ...paths])
        : Effect.succeed([entry.path]),
    );
    return below.flat().sort();
  });

type TestSeam = {
  readonly changes: FileChange[];
  readonly opened: string[];
  readonly picked: string[];
  /** Each report of the open folders, sorted. */
  readonly expanded: string[][];
  readonly hostMenu: string[];
  /** What was written to the clipboard: the page has no clipboard permission. */
  readonly copied: string[];
  readonly asked: string[];
  readonly files: () => Promise<readonly string[]>;
  readonly read: (path: string) => Promise<string>;
  readonly addFile: (path: string) => Promise<void>;
  readonly failList: (dir: string) => void;
  readonly dieOnDelete: (path: string) => void;
  readonly refuse: (path: string) => void;
  /** With `?callbackRef`: each call of the host's callback ref, and the handle it got last. */
  readonly refCalls: ("handle" | "null")[];
  handle: FileBrowserHandle | null;
  touch: () => void;
  /** Hold, release and list the calls at a root's gate (the workspace's unless `root` says). */
  readonly hold: (operation: GatedOperation, path: string, root?: keyof typeof gates) => void;
  readonly release: (operation: GatedOperation, path: string, root?: keyof typeof gates) => void;
  readonly pending: (root?: keyof typeof gates) => readonly string[];
};
const seam: TestSeam = {
  changes: [],
  opened: [],
  picked: [],
  expanded: [],
  hostMenu: [],
  copied: [],
  asked: [],
  files: () => Effect.runPromise(all(workspace)),
  read: (path) => Effect.runPromise(workspace.read(path)),
  addFile: (path) => Effect.runPromise(files.create(path, "file")),
  failList: (dir) => {
    failing.add(dir);
  },
  dieOnDelete: (path) => {
    dying.add(path);
  },
  refuse: (path) => {
    refusing.add(path);
  },
  refCalls: [],
  handle: null,
  touch: () => undefined,
  hold: (operation, path, root = "workspace") => gates[root].hold(operation, path),
  release: (operation, path, root = "workspace") => gates[root].release(operation, path),
  pending: (root = "workspace") => gates[root].pending(),
};
(window as unknown as { fileBrowserTest: TestSeam }).fileBrowserTest = seam;
Object.defineProperty(navigator, "clipboard", {
  value: {
    writeText: (text: string): Promise<void> => {
      seam.copied.push(text);
      return Promise.resolve();
    },
  },
});

const recordHandle = (handle: FileBrowserHandle | null): void => {
  seam.refCalls.push(handle === null ? "null" : "handle");
  seam.handle = handle;
};

const decorate = (entry: FileEntry): Decoration | undefined => {
  if (entry.path === "src/app.ts") return { mark: { text: "M", tone: "mod", label: "modified" } };
  if (entry.path === "docs/guide.md") return { mark: { text: "2", tone: "error", label: "2 problems" } };
  if (entry.path === "locked.md") return { disabled: true, title: "locked by the host" };
  if (params.has("readOnlyDocs") && (entry.path === "docs" || entry.path === "README.md"))
    return { readOnly: true };
  if (params.has("fixedDocs") && entry.path === "docs") return { fixed: true };
  return undefined;
};

function Page(): JSX.Element {
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    seam.touch = () => setGeneration((n) => n + 1);
  }, []);
  const hostDelete = params.get("hostDelete");
  return (
    <div className="page">
      <FileBrowser
        roots={[
          { id: "workspace", label: "Workspace", provider: workspace },
          { id: "builtin", label: "Built-in", provider: builtin, readOnly: true },
        ]}
        mode={params.get("mode") === "directories" ? "directories" : "files"}
        decorate={decorate}
        generation={generation}
        selected={params.get("selected")}
        menuItems={(entries) => [
          {
            label: "Host action",
            run: () => seam.hostMenu.push(entries.map((entry) => entry.path).join(",")),
          },
        ]}
        templates={() => [{ label: "note", name: "note.md", content: Effect.succeed("# Note\n") }]}
        confirmDelete={
          hostDelete === null
            ? undefined
            : (entries) => {
                // One question for all: asked and held under the paths joined by commas.
                const asked = entries.map((entry) => entry.path).join(",");
                return Effect.sync(() => {
                  seam.asked.push(asked);
                  return hostDelete !== "no";
                }).pipe(Effect.andThen((yes) => Effect.as(gates.workspace.pass("ask", asked), yes)));
              }
        }
        {...(params.has("checkPath")
          ? { checkPath: (path: string) => (path.endsWith(".lock") ? `${path} is kept` : undefined) }
          : {})}
        onOpen={(entry) => seam.opened.push(entry.path)}
        {...(params.has("expanded")
          ? { expanded: new Set((params.get("expanded") ?? "").split(",").filter(Boolean)) }
          : {})}
        onExpandedChange={(open) => seam.expanded.push([...open].sort())}
        onPick={(dir) => {
          const picks = params.get("picks");
          if (picks !== null && !picks.split(",").includes(dir)) return false;
          seam.picked.push(dir);
          return undefined;
        }}
        onChanged={(change) => seam.changes.push(change)}
        ref={params.has("callbackRef") ? recordHandle : undefined}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
