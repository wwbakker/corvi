/**
 * The changes' plans as the fake keeps them for a test: each one's text and the revision it is at,
 * read and written through `/api/changes/<id>/plan` under the server's contract — a write based on
 * a revision the plan has moved on from is refused (409) and the text stays, a write without a base
 * lands unconditionally (creation, "Keep mine"), a finished change's plan is a record no write
 * changes (400), and every write says `changes` on the event stream, as the route announces it.
 * A revision names the text, so writing the same text back is the same revision. The contract
 * itself is pinned against the real route in apps/server/test/plan.route.test.ts.
 *
 * `writeOutside` is an agent or an IDE editing `PLAN.md` on disk: the text moves to a new revision
 * and the server's `changes` event goes out, which is what the page re-reads on.
 */
import type { PlanDocDto, PlanWriteBodyDto } from "@corvi/contracts/api";
import type { FakeCorvi, FakeHandler } from "./server.ts";

export type FakePlans = {
  /** Answers `GET` and `PUT` on a known change's plan; anything else is left to the fake. */
  readonly handle: FakeHandler;
  /** The plan as it stands now: what `PLAN.md` holds. */
  readonly text: (id: string) => string | undefined;
  /** Change the file behind the page's back, and say so on the event stream. */
  readonly writeOutside: (id: string, text: string) => void;
};

/** The plans by change id; `finished` names the changes whose plan is a record. */
export const fakePlans = (
  fake: () => FakeCorvi,
  initial: Readonly<Record<string, string>>,
  finished: readonly string[] = [],
): FakePlans => {
  const plans = new Map<string, PlanDocDto>();
  const write = (id: string, text: string): PlanDocDto => {
    const doc = { text, revision: Bun.hash(text).toString(16) };
    plans.set(id, doc);
    return doc;
  };
  for (const [id, text] of Object.entries(initial)) write(id, text);

  return {
    handle: (request) => {
      const id = /^\/api\/changes\/([^/]+)\/plan$/.exec(request.path)?.[1];
      if (id === undefined) return undefined;
      const change = decodeURIComponent(id);
      const doc = plans.get(change);
      if (doc === undefined) return undefined;
      if (request.method === "GET") return doc;
      if (request.method !== "PUT") return undefined;
      if (finished.includes(change))
        return Response.json({ error: "this change is finished: its plan is read-only" }, { status: 400 });
      const body = request.body as PlanWriteBodyDto;
      if (body.baseRevision !== undefined && body.baseRevision !== doc.revision)
        return Response.json({ error: "the plan changed on disk: reload it before saving" }, { status: 409 });
      const written = write(change, body.text ?? "");
      fake().push("changes");
      return written;
    },
    text: (id) => plans.get(id)?.text,
    writeOutside: (id, text) => {
      write(id, text);
      fake().push("changes");
    },
  };
};
