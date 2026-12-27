/**
 * Navigation: the URL is the view, and the leave guard a page publishes before it can be left.
 *
 * `viewOf` and `pathOf` are the one place that knows which URL is which view — the shell, the
 * pages and the guard all go through them — so no component holds a path of its own.
 *
 * This module imports types only, and has to stay that way: `bun run screens` evaluates a base
 * revision's copy of it on its own, out of an extracted tree with nothing installed
 * (`readBaseRoutes`, scripts/screens/screens.ts), to learn which surfaces that revision had. A
 * runtime import here breaks that comparison; test/navigationImports.test.ts says so first.
 */
import type { ProvisionResult } from "./api.ts";
import type { Page } from "./Sidebar.tsx";

/** A configuration file to open: in a workspace (as this app names it), or in the built-ins its
 * server ships. */
export type ConfigFileTarget = {
  readonly workspace: string;
  readonly builtin: boolean;
  readonly path: string;
};

/** The views, switched by state: a router library would add a dependency to save nothing. */
export type View =
  | { name: "home" }
  | { name: "new" }
  /** The configuration files: the built-ins and each workspace's, in one tree. `open` is the file the
   * view opens on, once: the URL does not carry it. */
  | { name: "configuration"; open?: ConfigFileTarget }
  | { name: "projects" }
  | { name: "feedback" }
  | { name: "questions" }
  | { name: "events" }
  | { name: "ext-page"; id: string; extension: string }
  | { name: "settings"; /** The section to open on. */ section?: string }
  /** The file browser on its own, over files in memory: reached by its URL only. */
  | { name: "sandbox-file-browser" }
  /** A project, by its workspace as this app names it and its own id. */
  | { name: "project"; workspace: string; id: string; page: Page }
  | { name: "change"; source: string; id: string; page: Page; provision?: ProvisionResult[] };

/** A view with a fixed URL: everything but a change, a project and an extension's page, whose URLs
 * carry what they name. */
export type TopLevelView = Exclude<View, { name: "change" } | { name: "project" } | { name: "ext-page" }>;

/** A fixed view's route: the URL `pathOf` writes for it, and the older URLs that still open it. */
export type TopLevelRoute = {
  readonly view: TopLevelView;
  readonly path: string;
  readonly aliases?: readonly string[];
};

/** The fixed views and their URLs, read both ways by `viewOf` and `pathOf`. The pages the
 * Configuration view replaced (Harness profiles, Subagents, Workflows) keep their URLs as aliases
 * of it. */
export const TOP_LEVEL_ROUTES = [
  { view: { name: "home" }, path: "/" },
  { view: { name: "new" }, path: "/new" },
  {
    view: { name: "configuration" },
    path: "/configuration",
    aliases: [
      "/harnesses",
      "/subagents",
      "/workflows",
      "/workflows/templates",
      "/workflows/steps",
      "/workflows/steps/",
      "/workflow-templates",
      "/workflow-steps",
    ],
  },
  { view: { name: "projects" }, path: "/projects" },
  { view: { name: "feedback" }, path: "/feedback" },
  { view: { name: "questions" }, path: "/questions" },
  { view: { name: "events" }, path: "/events" },
  { view: { name: "settings" }, path: "/settings" },
  { view: { name: "sandbox-file-browser" }, path: "/sandbox/file-browser" },
] as const satisfies readonly TopLevelRoute[];

type RoutedView = (typeof TOP_LEVEL_ROUTES)[number]["view"];
/** A fixed view with no row in the table. A view added without one is named here, and the
 * assignment below fails to type-check. */
type UnroutedView = Exclude<TopLevelView["name"], RoutedView["name"]>;
const everyTopLevelViewIsRouted: [UnroutedView] extends [never] ? true : UnroutedView = true;
void everyTopLevelViewIsRouted;

/** Each path and alias in the table, to its view. */
const VIEW_BY_PATH: ReadonlyMap<string, TopLevelView> = new Map(
  TOP_LEVEL_ROUTES.flatMap((route: TopLevelRoute) =>
    [route.path, ...(route.aliases ?? [])].map((path) => [path, route.view] as const),
  ),
);

const sameView = (a: TopLevelView, b: TopLevelView): boolean => a.name === b.name;

/** /projects/<workspace>/<project>[/<page>]; undefined for a path that is not one. */
const projectViewOf = (path: string): View | undefined => {
  const m = /^\/projects\/([^/]+)\/([^/]+)(?:\/([^/]+))?/.exec(path);
  if (m === null) return undefined;
  try {
    return {
      name: "project",
      workspace: decodeURIComponent(m[1]!),
      id: decodeURIComponent(m[2]!),
      page: m[3] ?? "overview",
    };
  } catch {
    return undefined;
  }
};

/** The URL is the view: a fixed view's path or alias (`TOP_LEVEL_ROUTES`), /changes/<id>[/<page>],
 * a project's (`projectViewOf`), /<page> for an extension's page, everything else is home. The change's page segment is kept as
 * it is — the core's `dashboard` and `terminals`, or a tab an extension contributes — and
 * ChangeView resolves an id nobody offers to the plan, so a stale URL still renders something. A
 * change without a segment is its plan, where it opens. The pages are the server's
 * (`/api/pages`), so a top-level path resolves only once they are known — until then it is
 * home, and the resolution is redone when they arrive. */
export function viewOf(
  location: string,
  pages: readonly { readonly id: string; readonly extension: string }[] = [],
): View {
  // The URL is a path and, for a change, a `source` query: the local server is `""`, and a
  // remote change's local workspace id disambiguates an id two servers both minted.
  const question = location.indexOf("?");
  const path = question < 0 ? location : location.slice(0, question);
  const search = question < 0 ? "" : location.slice(question + 1);
  const source = new URLSearchParams(search).get("source") ?? "";
  const fixed = VIEW_BY_PATH.get(path);
  if (fixed !== undefined) return { ...fixed };
  // An old Workflows URL with a tab it never had is the Configuration view too.
  if (path.startsWith("/workflows/")) return { name: "configuration" };
  const project = projectViewOf(path);
  if (project !== undefined) return project;
  const m = /^\/changes\/([^/]+)(?:\/([^/]+))?/.exec(path);
  if (!m) {
    // A top-level path that names a page the server offered: the extension's own view. A path
    // that is not a well-formed encoding was never a page, and is home.
    if (!path.slice(1).includes("/")) {
      const raw = path.slice(1);
      let id = raw;
      try {
        id = decodeURIComponent(raw);
      } catch {
        return { name: "home" };
      }
      const page = pages.find((p) => p.id === id);
      if (page) return { name: "ext-page", id: page.id, extension: page.extension };
    }
    return { name: "home" };
  }
  const page = m[2] ?? "plan";
  return { name: "change", source, id: decodeURIComponent(m[1]!), page };
}

export function pathOf(view: View): string {
  switch (view.name) {
    case "change":
      return `/changes/${encodeURIComponent(view.id)}${view.page === "plan" ? "" : `/${view.page}`}${
        view.source === "" ? "" : `?source=${encodeURIComponent(view.source)}`
      }`;
    case "project":
      return `/projects/${encodeURIComponent(view.workspace)}/${encodeURIComponent(view.id)}${
        view.page === "overview" ? "" : `/${view.page}`
      }`;
    case "ext-page":
      return `/${view.id}`;
    default:
      return TOP_LEVEL_ROUTES.find((route: TopLevelRoute) => sameView(route.view, view))?.path ?? "/";
  }
}

/**
 * A page's leave guard: the view it guards, what it has unsaved, and the one save that ends it.
 * A page with a draft publishes one while it is mounted, and the shell consults it before any
 * navigation — clicks and Back alike. `view` is the guard's configuration: a held Back has
 * already moved the address bar, and the shell puts this view's URL back while the question is
 * pending, knowing no more than the view. `subject` is what the prompt says is at stake, in the
 * page's own words. `save` is the page's own save, so the prompt's "save and leave" and the
 * page's Save button cannot drift. It resolves to whether the edits were written: on `false`
 * the page explains itself and the user is still there.
 */
export type LeaveGuard = {
  readonly view: View;
  readonly dirty: boolean;
  readonly subject: string;
  readonly save: () => Promise<boolean>;
};
