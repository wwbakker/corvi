/**
 * One kind's files as the fake keeps them for a test (actions, harness profiles, subagents …): the
 * listing the page reads from `<path>`, and the writes and deletes it sends there landing in it.
 * The label and the off switch are read off the frontmatter the way the server reads them, so the
 * page sees the same listing after a write that a real server would answer with.
 *
 * Only what the pages read is modelled: no repository scope, no parse problems.
 */
import type { FakeHandler } from "./server.ts";

export type FakeFile = {
  readonly scope: "builtin" | "global" | "workspace";
  readonly id: string;
  readonly text: string;
};

export type FakeFileStore = {
  /** Answers the kind's `GET`, `PUT` and `DELETE` on `path`; anything else is left to the fake. */
  readonly handle: FakeHandler;
  /** The files as they stand now: what a real server would have on disk. */
  readonly file: (scope: FakeFile["scope"], id: string) => FakeFile | undefined;
};

const frontmatter = (text: string): string => /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";

/** A listing entry as the server writes one: where it is, the text, and what the page shows. */
const entry = (dir: string, withKey: boolean) => (file: FakeFile) => {
  const fields = frontmatter(file.text);
  const label = /^label:\s*(.+)$/m.exec(fields)?.[1]?.trim();
  const off = /^enabled:\s*false\s*$/m.test(fields);
  return {
    scope: file.scope,
    id: file.id,
    path: `/home/me/.config/corvi/${dir}/${file.id}.md`,
    text: file.text,
    ...(withKey ? { key: `${file.scope}:${file.id}` } : {}),
    ...(label === undefined ? {} : { label }),
    ...(off ? { enabled: false as const } : {}),
  };
};

/** A store answering at `path` (`/api/actions/files`), its files under `dir` in the listing's paths.
 * `withKey` adds the discovery key the harness profile listing carries. */
export const fakeFileStore = (
  path: string,
  dir: string,
  initial: readonly FakeFile[],
  options: { readonly withKey?: boolean } = {},
): FakeFileStore => {
  let files = [...initial];
  const listing = (): unknown => ({
    workspaces: [{ id: "default", name: "Default workspace" }],
    files: files.map(entry(dir, options.withKey ?? false)),
  });
  return {
    handle: (request) => {
      if (request.path !== path) return undefined;
      if (request.method === "PUT") {
        const written = request.body as FakeFile;
        files = [
          ...files.filter((file) => !(file.scope === written.scope && file.id === written.id)),
          { scope: written.scope, id: written.id, text: written.text },
        ];
      } else if (request.method === "DELETE") {
        const scope = request.search.get("scope");
        const id = request.search.get("id");
        files = files.filter((file) => !(file.scope === scope && file.id === id));
      }
      return listing();
    },
    file: (scope, id) => files.find((file) => file.scope === scope && file.id === id),
  };
};
