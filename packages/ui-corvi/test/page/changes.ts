/**
 * The changes as the fake keeps them for a test file: the list the column reads, each change's
 * record and the rest of its page (`changePage`), and the changes the page creates (`POST
 * /api/changes`, the wizard) or a test adds — landing in the same list, so the page reads them
 * back as it would from a server. An id already taken is refused and a rename is kept, as the server
 * does (`apps/server/test/changes.test.ts`, `apps/server/test/ideation.test.ts`).
 *
 * Each change's page is a fresh install's: its two prompts, and the review extension's tab. Only
 * what the pages read is modelled: a created change is recorded as asked, with no provisioning, and
 * its plan is what it was created with.
 */
import type { ChangeWireDto, CreateChangeBodyDto, ProvisionedChangeDto, UrlDto } from "@corvi/contracts/api";
import type { PromptSummaryDto, RunResultDto } from "@corvi/contracts/scripts-and-prompts";
import { change as defaultChange, changePage } from "./answers.ts";
import type { FakeHandler } from "./server.ts";

export type FakeChanges = {
  /** Answers the changes' reads and creation; anything else is left to the fake. */
  readonly handle: FakeHandler;
  /** Add a change, as another client creating one would. */
  readonly add: (id: string, title: string, state?: ChangeWireDto["state"]) => ChangeWireDto;
  readonly get: (id: string) => ChangeWireDto | undefined;
};

/** The prompts a change's page offers: the two a fresh install has, as they ship (each into the
 * agent you are on). It has no script. */
const prompts: PromptSummaryDto[] = [
  {
    key: "builtin:brief",
    label: "Send PLAN.md instructions",
    target: "active",
    source: "builtin",
  },
  {
    key: "builtin:workflow",
    label: "Follow the workflow",
    target: "active",
    source: "builtin",
  },
];

const record = (id: string, title: string, state: ChangeWireDto["state"]): ChangeWireDto => ({
  ...defaultChange,
  id,
  branch: id,
  title,
  state,
  // A finished change says when, as the store records it on completing or cancelling.
  ...(state === "Completed" || state === "Cancelled" ? { completedAt: "2026-12-02T09:00:00.000Z" } : {}),
});

export const fakeChanges = (
  initial: readonly { id: string; title: string; state: ChangeWireDto["state"] }[],
): FakeChanges => {
  const changes = new Map<string, ChangeWireDto>();
  const plans = new Map<string, string>();
  const add: FakeChanges["add"] = (id, title, state = "Ideation") => {
    const added = record(id, title, state);
    changes.set(id, added);
    return added;
  };
  for (const one of initial) add(one.id, one.title, one.state);

  return {
    add,
    get: (id) => changes.get(id),
    handle: (request) => {
      if (request.path === "/api/changes") {
        if (request.method === "GET") return [...changes.values()];
        if (request.method !== "POST") return undefined;
        // The page always names the change.
        const body = request.body as CreateChangeBodyDto & { readonly id: string };
        if (changes.has(body.id))
          return Response.json({ error: `change already exists: ${body.id}` }, { status: 409 });
        const created = add(body.id, body.title ?? body.id, body.state ?? "Ideation");
        if (body.plan !== undefined) plans.set(body.id, body.plan);
        return Response.json({ change: created, provision: [], refresh: [] } satisfies ProvisionedChangeDto, {
          status: 201,
        });
      }
      const at = /^\/api\/changes\/([^/]+)(\/.*)?$/.exec(request.path);
      if (at === null) return undefined;
      // A script or a prompt run lands in a new window, as the server says when it opens one.
      if (request.method === "POST" && (at[2] === "/scripts" || at[2] === "/prompts"))
        return { submitted: true, started: true, window: { id: "@2", label: "run" } } satisfies RunResultDto;
      const id = decodeURIComponent(at[1]!);
      const found = changes.get(id);
      if (found === undefined) return undefined;
      if (request.method === "PATCH" && at[2] === undefined) {
        const { title } = request.body as { readonly title?: string };
        // Only the name is modelled: any other edit is the test's to answer.
        if (title === undefined) return undefined;
        const renamed: ChangeWireDto = { ...found, title, titleEdited: true };
        changes.set(id, renamed);
        return renamed;
      }
      if (request.method !== "GET") return undefined;
      if (at[2] === undefined) return found;
      if (at[2] === "/terminal") return { url: `/api/changes/${at[1]!}/terminal/socket` } satisfies UrlDto;
      if (at[2] === "/prompts") return prompts;
      if (at[2] === "/scripts") return [];
      // The review extension's tab, as a fresh install has it: the change row's keys count it.
      if (at[2] === "/tabs")
        return { tabs: [{ id: "review", title: "Files", extension: "review", layout: "full" }] };
      const plan = plans.get(id);
      if (at[2] === "/plan" && plan !== undefined) return { text: plan, revision: "r1" };
      return changePage(id, found.title ?? id)[request.path];
    },
  };
};
