/**
 * The projects as the fake keeps them for a test file: the list the Projects page reads, each one's
 * record with its folder of files (`configFiles.ts` answers the file API over it), its terminal
 * windows, and its orchestrator, which can be started, stopped and prompted. An edit of the record is
 * refused when it names another version of `PROJECT.md` than the one there, as the server refuses it
 * (`apps/server/test/projects.test.ts`).
 */
import type { TerminalWindowDto, WindowActionBodyDto } from "@corvi/contracts/api";
import type { OrchestratorOverviewDto } from "@corvi/contracts/orchestrator";
import {
  PROJECT_FILE,
  projectWindowsKey,
  type ProjectCreateDto,
  type ProjectDetailDto,
  type ProjectUpdateDto,
} from "@corvi/contracts/projects";

import { fakeConfigFiles } from "./configFiles.ts";
import type { FakeHandler } from "./server.ts";

const WORKSPACE = "default";

type Kept = { title: string; repositories: readonly string[]; archived: boolean };

export type FakeProjects = {
  readonly handle: FakeHandler;
  readonly add: (id: string, record: Partial<Kept>, about?: string) => void;
  /** A file's text as it stands now, or undefined when it is not there. */
  readonly text: (id: string, file: string) => string | undefined;
  readonly write: (id: string, file: string, text: string) => void;
  /** Whether a project that is not archived has the repository. */
  readonly covers: (repository: string) => boolean;
  /** Open a window in the project, as an agent would. */
  readonly openWindow: (id: string, label: string) => void;
  /** Changes of the status the orchestrator's view reads. */
  readonly status: (fields: Record<string, unknown>) => void;
  /** Changes of the workspace's overview. */
  readonly overview: (fields: Partial<OrchestratorOverviewDto>) => void;
  readonly prompts: () => number;
};

const conflict = (): Response =>
  Response.json({ error: `${PROJECT_FILE} changed since it was read` }, { status: 409 });

export const fakeProjects = (): FakeProjects => {
  const files = fakeConfigFiles();
  const projects = new Map<string, Kept>();
  const windows = new Map<string, TerminalWindowDto[]>();
  const running = new Set<string>();
  let status: Record<string, unknown> = {};
  let overview: Partial<OrchestratorOverviewDto> = {};
  let prompts = 0;
  let opened = 0;

  const place = (id: string): { workspace: string; project: string } => ({
    workspace: WORKSPACE,
    project: id,
  });
  const aboutOf = (id: string): string =>
    (files.text(place(id), PROJECT_FILE) ?? "").replace(/^---\n[\s\S]*?\n---\n/, "");
  const writeRecord = (id: string, record: Kept, about: string): void => {
    projects.set(id, record);
    const lines = [`title: ${record.title}`, ...(record.archived ? ["archived: true"] : [])];
    if (record.repositories.length > 0)
      lines.push("repositories:", ...record.repositories.map((path) => `  - ${path}`));
    files.write(place(id), PROJECT_FILE, `---\n${lines.join("\n")}\n---\n${about}`);
  };
  const detail = (id: string): ProjectDetailDto => ({
    id,
    workspace: WORKSPACE,
    path: `/projects/${id}`,
    ...projects.get(id)!,
    revision: Bun.hash(files.text(place(id), PROJECT_FILE) ?? "").toString(16),
    history: {
      latest: { hash: "abc", subject: "Create the project", at: new Date().toISOString() },
      uncommitted: 0,
    },
  });
  const openWindow = (id: string, label: string): string => {
    opened += 1;
    const pane = `%p${opened}`;
    const others = (windows.get(id) ?? []).map((one) => ({ ...one, active: false }));
    const window: TerminalWindowDto = {
      index: others.length,
      id: `@p${opened}`,
      label,
      detail: "~",
      attention: false,
      active: true,
      activity: false,
      panes: [pane],
      activePane: pane,
    };
    windows.set(id, [...others, window]);
    return window.id;
  };
  const pane = (id: string): unknown => ({
    ...place(id),
    running: running.has(id),
    ...(running.has(id)
      ? { sessionId: `w-${id}`, socket: `/api/orchestrator/${WORKSPACE}/${id}/terminal/socket` }
      : {}),
  });

  const orchestrator: FakeHandler = ({ method, path, search }) => {
    const id = search.get("project") ?? "";
    switch (`${method} ${path}`) {
      case "GET /api/orchestrator/overview":
        return {
          workspace: WORKSPACE,
          maxActive: 3,
          active: 0,
          open: 0,
          freeSlots: 3,
          projects: [...projects]
            .filter(([, { archived }]) => !archived)
            .map(([project, { title }]) => ({
              project,
              title,
              running: running.has(project),
              queued: 0,
              open: 0,
            })),
          uncovered: [],
          ...overview,
        };
      case "GET /api/orchestrator/status":
        return {
          ...place(id),
          maxActive: 3,
          active: 0,
          open: 0,
          cooldownSeconds: 60,
          freeSlots: 3,
          queue: [],
          changes: [],
          others: [],
          revision: "r",
          ...status,
        };
      case "GET /api/orchestrator/pane":
        return pane(id);
      case "POST /api/orchestrator/pane":
        running.add(id);
        return pane(id);
      case "DELETE /api/orchestrator/pane":
        running.delete(id);
        return pane(id);
      case "POST /api/orchestrator/pane/prompt":
        prompts += 1;
        return pane(id);
      default:
        return undefined;
    }
  };

  const handle: FakeHandler = (request) => {
    const { method, path, body } = request;
    const answered = orchestrator(request) ?? files.handle(request);
    if (answered !== undefined) return answered;
    if (path === "/api/terminals")
      return Object.fromEntries(
        [...windows].map(([id, list]) => [projectWindowsKey(WORKSPACE, id), list] as const),
      );
    if (path === "/api/projects") {
      if (method === "GET") return { projects: [...projects.keys()].map(detail) };
      const { title, repositories = [], about = "" } = body as ProjectCreateDto;
      const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      writeRecord(id, { title, repositories, archived: false }, about);
      return Response.json(detail(id), { status: 201 });
    }
    const at = /^\/api\/projects\/([^/]+)(\/.*)?$/.exec(path);
    const id = at?.[1];
    if (at === null || id === undefined || !projects.has(id)) return undefined;
    switch (`${method} ${at[2] ?? ""}`) {
      case "GET ":
        return detail(id);
      case "PATCH ": {
        const { revision, ...edit } = body as ProjectUpdateDto;
        if (revision !== detail(id).revision) return conflict();
        writeRecord(id, { ...projects.get(id)!, ...edit }, aboutOf(id));
        return detail(id);
      }
      case "GET /terminal":
        return { url: `/api/projects/${WORKSPACE}/${id}/terminal/socket` };
      case "GET /harness-profiles":
        return {
          harnessProfiles: [{ key: "builtin:pi", id: "pi", label: "Pi", source: "builtin", harness: "pi" }],
          skipped: [],
          selection: { userDefault: "builtin:pi", subagentDefault: "builtin:pi" },
        };
      case "GET /harness-sessions":
        return [];
      case "GET /terminal/windows":
        return windows.get(id) ?? [];
      case "POST /harness-window":
        return { window: openWindow(id, "pi"), windows: windows.get(id) };
      case "POST /terminal/windows": {
        const action = body as WindowActionBodyDto;
        const now = windows.get(id) ?? [];
        if (action.action === "new") openWindow(id, "shell");
        if (action.action === "select")
          windows.set(
            id,
            now.map((one) => ({ ...one, active: one.id === action.window })),
          );
        return windows.get(id) ?? [];
      }
      default:
        return undefined;
    }
  };

  return {
    handle,
    add: (id, record, about = "") =>
      writeRecord(id, { title: id, repositories: [], archived: false, ...record }, about),
    text: (id, file) => files.text(place(id), file),
    write: (id, file, text) => files.write(place(id), file, text),
    covers: (repository) =>
      [...projects.values()].some((one) => !one.archived && one.repositories.includes(repository)),
    openWindow: (id, label) => void openWindow(id, label),
    status: (fields) => {
      status = { ...status, ...fields };
    },
    overview: (fields) => {
      overview = { ...overview, ...fields };
    },
    prompts: () => prompts,
  };
};
