/** The parked long polls that are not a subagent's (`inbox next`, `orchestrator await`): each
 * passes its request's signal to the route runtime, so a client that hangs up ends the park at
 * once instead of leaving it to its horizon. The routes are called with a client signal, the way
 * `serve` hands one over (the listener's own hang-up wiring is pinned in `serve.test.ts`); the
 * subagent polls are pinned in `subagents.instances.test.ts`, where their waiters are visible.
 */
import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdir } from "node:fs/promises";
import { Effect } from "effect";

import type { Change } from "@corvi/changes/record";
import { changeDir, writeChange } from "../src/change/server/index.ts";
import { orchestratorRoutes } from "../src/orchestrator/routes.ts";
import { createProject } from "../src/projects/server/store.ts";
import { workspaceById } from "../src/workspace/server/index.ts";
import { questionsRoutes } from "../src/questions/routes.ts";

type ParkedRoute = { GET: (req: Request & { params: Record<string, string> }) => Promise<Response> };

const saved = {
  inbox: process.env.CORVI_INBOX_POLL_MS,
  orchestrator: process.env.CORVI_ORCHESTRATOR_AWAIT_MS,
};
const restore = (key: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

beforeAll(() => {
  // Horizons far beyond the waits below: only the hang-up can end these parks in time.
  process.env.CORVI_INBOX_POLL_MS = "60000";
  process.env.CORVI_ORCHESTRATOR_AWAIT_MS = "60000";
});

afterAll(() => {
  restore("CORVI_INBOX_POLL_MS", saved.inbox);
  restore("CORVI_ORCHESTRATOR_AWAIT_MS", saved.orchestrator);
});

/** Start the route, give it time to park, hang up, and say how it ended and how fast. */
const parkThenHangUp = async (
  route: ParkedRoute,
  path: string,
  params: Record<string, string>,
): Promise<{ readonly ended: string; readonly afterMs: number }> => {
  const client = new AbortController();
  const request = Object.assign(new Request(`http://localhost${path}`, { signal: client.signal }), {
    params,
  });
  const ended = route.GET(request).then(
    (response) => `answered ${response.status}`,
    () => "interrupted",
  );
  // A guessed wait, as neither park is observable from outside: the inbox's registry is private
  // and the orchestrator's wait is a re-read loop. It only has to outlast a wrong request, which
  // answers 400 at once and would show here; a slow machine makes it a weaker check, never a
  // failing one.
  const early = await Promise.race([ended, Bun.sleep(300).then(() => "parked")]);
  expect(early).toBe("parked");
  const at = Date.now();
  client.abort();
  return { ended: await ended, afterMs: Date.now() - at };
};

test("a parked inbox next whose extension hangs up is interrupted at once", async () => {
  const change = {
    id: `HANGUP-${Math.random().toString(36).slice(2, 8)}`,
    branch: "hangup",
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-01-01T00:00:00.000Z",
  } as Change;
  await mkdir(changeDir(change), { recursive: true });
  await Effect.runPromise(writeChange(change));
  // A session no host knows is never idle at its prompt: the poll parks until its horizon.
  const { ended, afterMs } = await parkThenHangUp(
    questionsRoutes["/api/changes/:id/inbox/next"] as ParkedRoute,
    `/api/changes/${change.id}/inbox/next?session=nobody&incarnation=0`,
    { id: change.id },
  );
  expect(ended).toBe("interrupted");
  expect(afterMs).toBeLessThan(2_000);
});

test("a parked orchestrator await whose client hangs up is interrupted at once", async () => {
  const { id } = await Effect.runPromise(createProject(workspaceById(undefined).id, { title: "Hang up" }));
  const { ended, afterMs } = await parkThenHangUp(
    orchestratorRoutes["/api/orchestrator/await"] as ParkedRoute,
    `/api/orchestrator/await?project=${id}`,
    {},
  );
  expect(ended).toBe("interrupted");
  expect(afterMs).toBeLessThan(2_000);
});
