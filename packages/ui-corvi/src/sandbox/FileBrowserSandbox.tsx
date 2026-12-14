/**
 * A page for looking at the file browser on its own, before any screen uses it: two roots in
 * memory (a workspace, and a read-only built-in one) with an example of each thing a host adds —
 * git letters and a problem mark, a row switched off, a menu entry and a "New…" template. Opening a
 * file shows its text beside the tree, and what the browser did is listed under it.
 *
 * Reached only by its URL (`/sandbox/file-browser`); the screenshot catalog captures it. The files
 * are this page's own and start over each time it is opened.
 */
import { type JSX, useMemo, useState } from "react";
import { Effect } from "effect";
import type { Decoration, FileChange, FileEntry, FileRoot } from "@corvi/ui-file-browser/browser";
import { memoryProvider } from "@corvi/ui-file-browser/memory-provider";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import { FileBrowserPane } from "../file-browser/FileBrowserPane.tsx";

const WORKSPACE_FILES: Readonly<Record<string, string>> = {
  "README.md": "# Sandbox workspace\n\nFiles held in memory, for trying the browser.\n",
  "agents/review/reviewer.subagent.md": "---\nname: reviewer\n---\nReview the change.\n",
  "agents/review/strict.subagent.md": "---\nname: strict\n---\nReview it strictly.\n",
  "scripts/setup.script.md": "---\ntarget: shell\n---\nbun run setup\n",
  "prompts/brief.prompt.md": "---\ntarget: agent\n---\nSummarise the plan.\n",
  "workflows/feature.workflow.yaml": "name: Feature\nsteps: []\n",
  "skills/release/SKILL.md": "# Release\n\nHow to cut a release.\n",
  "src/app.ts": "export const app = (): string => 'hello';\n",
  "src/lib/paths.ts": "export const join = (a: string, b: string): string => `${a}/${b}`;\n",
  "notes.txt": "Things to remember.\n",
  "old.prompt.md": "---\ntarget: agent\n---\nNo longer used.\n",
};

const BUILTIN_FILES: Readonly<Record<string, string>> = {
  "reviewer.subagent.md": "---\nname: reviewer\n---\nThe shipped reviewer.\n",
  "feature.workflow.yaml": "name: Feature\nsteps: [plan, implement, review]\n",
  "skills/corvi/SKILL.md": "# Corvi\n\nHow to work inside Corvi.\n",
};

const decorate = (entry: FileEntry): Decoration | undefined => {
  switch (entry.path) {
    case "src/app.ts":
      return { mark: { text: "M", tone: "mod", label: "modified" } };
    case "notes.txt":
      return { mark: { text: "?", tone: "add", label: "untracked" } };
    case "workflows/feature.workflow.yaml":
      return {
        mark: { text: "1", tone: "error", label: "1 problem" },
        title: "steps: a workflow needs at least one step",
      };
    case "old.prompt.md":
      return { dimmed: true, mark: { text: "off", tone: "muted", label: "switched off" } };
    case "scripts/setup.script.md":
      return { disabled: true, title: "In use by a running change: it cannot be changed now" };
    default:
      return undefined;
  }
};

const describeChange = (change: FileChange): string => {
  switch (change.type) {
    case "created":
      return `made ${change.path}`;
    case "moved":
      return `moved ${change.from} → ${change.to}`;
    case "copied":
      return `copied ${change.from} → ${change.to}`;
    case "deleted":
      return `deleted ${change.path}`;
  }
};

export function FileBrowserSandbox(): JSX.Element {
  const roots = useMemo(
    (): readonly FileRoot[] => [
      {
        id: "workspace",
        label: "Workspace",
        provider: memoryProvider({ files: WORKSPACE_FILES, directories: ["empty"] }),
      },
      {
        id: "builtin",
        label: "Built-in",
        provider: memoryProvider({ files: BUILTIN_FILES }, { readOnly: true }),
        readOnly: true,
      },
    ],
    [],
  );
  const [rootId, setRootId] = useState("workspace");
  const [open, setOpen] = useState<{ readonly path: string; readonly text: string } | null>(null);
  const [log, setLog] = useState<readonly string[]>([]);
  const say = (line: string): void => setLog((before) => [line, ...before].slice(0, 8));
  const provider = roots.find((root) => root.id === rootId)?.provider;

  return (
    <div className="page sandbox-page">
      <PageChrome title="File browser sandbox" />
      <p className="hint">
        The file browser on its own, over files held in memory: nothing here touches the disk, and the files
        start over when the page is opened again. <kbd>Ctrl</kbd>+<kbd>Space</kbd> shows the keys.
      </p>
      <div className="sandbox-split">
        <div className="sandbox-browser">
          <FileBrowserPane
            leaderGroup="sandbox-file-browser"
            roots={roots}
            root={rootId}
            onRootChange={(id) => {
              setRootId(id);
              setOpen(null);
            }}
            selected={open?.path ?? null}
            decorate={decorate}
            menuItems={(entries) => [
              {
                label: "Show in the log",
                run: () => say(`asked about ${entries.map((entry) => entry.path).join(", ")}`),
              },
            ]}
            templates={(dir) => [
              {
                label: "prompt",
                name: "new.prompt.md",
                content: Effect.succeed(
                  `---\ntarget: agent\n---\nA prompt in ${dir === "" ? "the root" : dir}.\n`,
                ),
              },
              {
                label: "script",
                name: "new.script.md",
                content: Effect.succeed("---\ntarget: shell\n---\necho hello\n"),
              },
            ]}
            onOpen={(entry) => {
              if (provider === undefined) return;
              void Effect.runPromise(
                provider.read(entry.path).pipe(Effect.orElseSucceed(() => "(it could not be read)")),
              ).then((text) => setOpen({ path: entry.path, text }));
            }}
            onChanged={(change) => {
              say(describeChange(change));
              setOpen((shown) => {
                if (shown === null) return null;
                const under = (path: string): boolean =>
                  shown.path === path || shown.path.startsWith(`${path}/`);
                if (change.type === "deleted" && under(change.path)) return null;
                if (change.type === "moved" && under(change.from))
                  return { ...shown, path: `${change.to}${shown.path.slice(change.from.length)}` };
                return shown;
              });
            }}
          />
        </div>
        <section className="sandbox-preview" aria-label="Open file">
          {open === null ? (
            <p className="hint">Open a file to see its text here.</p>
          ) : (
            <>
              <h3>
                <code>{open.path}</code>
              </h3>
              <pre>{open.text}</pre>
            </>
          )}
          <h3>What the browser did</h3>
          {log.length === 0 ? (
            <p className="hint">nothing yet</p>
          ) : (
            <ol className="sandbox-log">
              {log.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
