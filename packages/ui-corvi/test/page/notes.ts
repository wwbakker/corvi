/**
 * The changes' notes as the fake keeps them for a test: the Notes widget on each known change's
 * dashboard, and its text read and written through the notes extension's own route. A save answers
 * the text it wrote. What the server does with them is pinned in `apps/server/test/notes.test.ts`.
 */
import type { ChangeWidgetsResponseDto } from "@corvi/contracts/api";
import type { FakeHandler } from "./server.ts";

export type FakeNotes = {
  /** Answers the widgets and notes of the known changes; anything else is left to the fake. */
  readonly handle: FakeHandler;
  /** A change's notes as they stand now. */
  readonly text: (id: string) => string | undefined;
};

/** The notes by change id. */
export const fakeNotes = (initial: Readonly<Record<string, string>>): FakeNotes => {
  const notes = new Map(Object.entries(initial));
  return {
    text: (id) => notes.get(id),
    handle: (request) => {
      const widgets = /^\/api\/changes\/([^/]+)\/widgets$/.exec(request.path)?.[1];
      if (widgets !== undefined && request.method === "GET" && notes.has(decodeURIComponent(widgets)))
        return {
          widgets: [{ id: "notes", title: "Notes", extension: "notes", column: "left" }],
        } satisfies ChangeWidgetsResponseDto;
      const at = /^\/api\/ext\/notes\/changes\/([^/]+)\/notes$/.exec(request.path)?.[1];
      if (at === undefined) return undefined;
      const id = decodeURIComponent(at);
      if (!notes.has(id)) return undefined;
      if (request.method === "PUT") notes.set(id, (request.body as { readonly text?: string }).text ?? "");
      else if (request.method !== "GET") return undefined;
      return { text: notes.get(id) };
    },
  };
};
