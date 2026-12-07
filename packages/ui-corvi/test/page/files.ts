/**
 * One kind's files as the fake keeps them for a test (actions, harness profiles, subagents …): the
 * listing the page reads from `<path>`, the writes and deletes it sends there landing in it, and —
 * when the store is given checkouts — the change-scoped route the Repositories block reads and
 * writes. The label, the off switch and the problems are read off the text the way the server reads
 * them: by the kind's own parser when the store is given one (`parse`), so a write the server would
 * refuse is refused with its reasons, and by the frontmatter's `label` and `enabled` otherwise.
 *
 * Only what the pages read is modelled: no id checks, no unreadable files.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ActionFileDto } from "@corvi/contracts/actions";
import type { WorkflowFileDto } from "@corvi/contracts/change-workflow";
import { harnessProfileKeyOf, type HarnessProfileFileDto } from "@corvi/contracts/harness-profiles";
import type { SubagentProfileFileDto } from "@corvi/contracts/subagents";
import type { FakeHandler } from "./server.ts";

export type FakeFile = {
  readonly scope: "builtin" | "global" | "workspace" | "repository";
  readonly id: string;
  readonly text: string;
  /** A workspace file's workspace: the fake's one (`default`) when left out. */
  readonly workspace?: string;
  /** A repository file's change and the repository (checkout name) it is in. */
  readonly change?: string;
  readonly repository?: string;
};

/** What a kind's parser makes of a file's text, as the server lists it. */
export type ParsedFile = {
  readonly label?: string;
  readonly enabled?: false;
  readonly problems?: readonly string[];
};

/** Which of several files of one id: a workspace's, or a change's checkout's. */
export type FilePlace = {
  readonly workspace?: string;
  readonly change?: string;
  readonly repository?: string;
};

export type FakeFileStoreOptions = {
  /** Add the discovery key the harness profile listing carries. */
  readonly withKey?: boolean;
  /** The kind's parser, given the file's text and id: what the listing says of a file, and a write
   * with problems refused as the server refuses it (400, the reasons joined). */
  readonly parse?: (text: string, id: string) => ParsedFile;
  /** The files' extension, in the listing's paths: Markdown unless said otherwise. */
  readonly extension?: string;
  /** The change-scoped route (`action-files`, `subagent-files` …) and each change's checkouts by
   * repository name: one block each in the Repositories view, files or none. */
  readonly repositories?: {
    readonly route: string;
    readonly checkouts: Readonly<Record<string, readonly string[]>>;
  };
};

export type FakeFileStore = {
  /** Answers the kind's `GET`, `PUT` and `DELETE` on `path` (and on the change-scoped route);
   * anything else is left to the fake. */
  readonly handle: FakeHandler;
  /** A file as it stands now: what a real server would have on disk. */
  readonly file: (scope: FakeFile["scope"], id: string, place?: FilePlace) => FakeFile | undefined;
  /** Every file as it stands now. */
  readonly files: () => readonly FakeFile[];
  /** Write a file as something other than the page would — another window, a save-as on the
   * server's side — unchecked, replacing the one at its place. */
  readonly write: (file: FakeFile) => void;
};

const WORKSPACE = { id: "default", name: "Default workspace" } as const;

const frontmatter = (text: string): string => /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";

/** The frontmatter's label and off switch, for a kind whose test gives no parser. */
const fieldsOf = (text: string): ParsedFile => {
  const fields = frontmatter(text);
  const label = /^label:\s*(.+)$/m.exec(fields)?.[1]?.trim();
  return {
    ...(label === undefined ? {} : { label }),
    ...(/^enabled:\s*false\s*$/m.test(fields) ? { enabled: false as const } : {}),
  };
};

/** The shipped files of a kind, read from the package that ships them (`builtinActionsDir()` …):
 * the built-in scope's listing, with the text the create flow's templates copy. */
export const shippedFiles = (dir: string, extension = ".md"): FakeFile[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith(extension))
    .sort()
    .map((name) => ({
      scope: "builtin" as const,
      id: name.slice(0, -extension.length),
      text: readFileSync(join(dir, name), "utf8"),
    }));

/** One listing entry: every kind's file DTO at once (they share the shape), the harness profiles'
 * key only when the store lists one. A field one of them drops or retypes fails the typecheck. */
type ListedFile = ActionFileDto &
  SubagentProfileFileDto &
  WorkflowFileDto &
  Omit<HarnessProfileFileDto, "key"> & { readonly key?: string };

/** A listing as every kind's files route answers it. */
type Listing = {
  readonly workspaces: readonly { readonly id: string; readonly name: string }[];
  readonly files: readonly ListedFile[];
};

/** The Repositories view's listing, as every kind's change-scoped route answers it. */
type RepositoryListing = {
  readonly repositories: readonly { readonly repository: string; readonly files: readonly ListedFile[] }[];
};

const badRequest = (message: string): Response => Response.json({ error: message }, { status: 400 });

/** A store answering at `path` (`/api/actions/files`), its files under `dir` in the listing's paths. */
export const fakeFileStore = (
  path: string,
  dir: string,
  initial: readonly FakeFile[],
  options: FakeFileStoreOptions = {},
): FakeFileStore => {
  const parse = options.parse ?? fieldsOf;
  const extension = options.extension ?? ".md";
  const where = (file: FakeFile): string =>
    file.scope === "repository"
      ? `/home/me/${file.repository}/.corvi/${dir}`
      : file.scope === "builtin"
        ? `/opt/corvi/builtins/${dir}`
        : file.scope === "workspace"
          ? `/home/me/.config/corvi/workspaces/${file.workspace ?? WORKSPACE.id}/${dir}`
          : `/home/me/.config/corvi/${dir}`;
  /** A listing entry as the server writes one: where it is, the text, and what its parser says. */
  const entry = (file: FakeFile): ListedFile => {
    const parsed = parse(file.text, file.id);
    return {
      scope: file.scope,
      ...(file.scope === "workspace"
        ? { workspace: file.workspace ?? WORKSPACE.id, workspaceLabel: WORKSPACE.name }
        : {}),
      ...(file.scope === "repository" ? { repository: file.repository } : {}),
      id: file.id,
      path: `${where(file)}/${file.id}${extension}`,
      text: file.text,
      ...(options.withKey
        ? {
            key: harnessProfileKeyOf(
              file.scope,
              file.scope === "workspace" ? file.workspace : file.repository,
              file.id,
            ),
          }
        : {}),
      ...(parsed.label === undefined ? {} : { label: parsed.label }),
      ...(parsed.enabled === false ? { enabled: false as const } : {}),
      ...(parsed.problems === undefined || parsed.problems.length === 0 ? {} : { problems: parsed.problems }),
    };
  };

  let files = initial.map((file) =>
    file.scope === "workspace" && file.workspace === undefined ? { ...file, workspace: WORKSPACE.id } : file,
  );
  const same = (a: FakeFile, b: FakeFile): boolean =>
    a.scope === b.scope &&
    a.id === b.id &&
    a.workspace === b.workspace &&
    a.change === b.change &&
    a.repository === b.repository;
  const store = (written: FakeFile): void => {
    files = [...files.filter((file) => !same(file, written)), written];
  };
  const put = (written: FakeFile): Response | undefined => {
    const problems = parse(written.text, written.id).problems ?? [];
    if (problems.length > 0) return badRequest(problems.join("; "));
    store(written);
    return undefined;
  };

  const listing = (): Listing => ({
    workspaces: [WORKSPACE],
    files: files.filter((file) => file.scope !== "repository").map(entry),
  });
  const repositoryListing = (change: string): RepositoryListing => ({
    repositories: (options.repositories?.checkouts[change] ?? []).map((repository) => ({
      repository,
      files: files
        .filter(
          (file) => file.scope === "repository" && file.change === change && file.repository === repository,
        )
        .map(entry),
    })),
  });
  const repositoryRoute =
    options.repositories === undefined
      ? undefined
      : new RegExp(`^/api/changes/([^/]+)/${options.repositories.route}$`);

  return {
    handle: (request) => {
      const change = repositoryRoute?.exec(request.path)?.[1];
      if (change !== undefined) {
        const id = decodeURIComponent(change);
        if (request.method === "PUT") {
          const body = request.body as { repository: string; id: string; text: string };
          const refused = put({
            scope: "repository",
            change: id,
            repository: body.repository,
            id: body.id,
            text: body.text,
          });
          if (refused !== undefined) return refused;
        } else if (request.method === "DELETE") {
          const repository = request.search.get("repository") ?? undefined;
          const gone = request.search.get("id");
          files = files.filter(
            (file) =>
              !(
                file.scope === "repository" &&
                file.change === id &&
                file.repository === repository &&
                file.id === gone
              ),
          );
        }
        return repositoryListing(id);
      }
      if (request.path !== path) return undefined;
      if (request.method === "PUT") {
        const body = request.body as {
          scope: "global" | "workspace";
          workspace?: string;
          id: string;
          text: string;
        };
        const refused = put({
          scope: body.scope,
          id: body.id,
          text: body.text,
          ...(body.scope === "workspace" ? { workspace: body.workspace ?? WORKSPACE.id } : {}),
        });
        if (refused !== undefined) return refused;
      } else if (request.method === "DELETE") {
        const scope = request.search.get("scope");
        const id = request.search.get("id");
        const workspace = request.search.get("workspace") ?? WORKSPACE.id;
        files = files.filter(
          (file) =>
            !(
              file.scope === scope &&
              file.id === id &&
              (scope !== "workspace" || file.workspace === workspace)
            ),
        );
      }
      return listing();
    },
    file: (scope, id, place = {}) =>
      files.find(
        (file) =>
          file.scope === scope &&
          file.id === id &&
          (place.workspace === undefined || file.workspace === place.workspace) &&
          (place.change === undefined || file.change === place.change) &&
          (place.repository === undefined || file.repository === place.repository),
      ),
    files: () => files,
    write: (file) =>
      store(
        file.scope === "workspace" && file.workspace === undefined
          ? { ...file, workspace: WORKSPACE.id }
          : file,
      ),
  };
};
