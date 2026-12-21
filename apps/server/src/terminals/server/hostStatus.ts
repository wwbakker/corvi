/**
 * What the running host is, versus the one this server would have started.
 *
 * The answer begins with `host.sock.owner.json`, so the common cases — no host, or ours — cost a
 * file read on the status route's poll. Only a host that is not ours is asked how many sessions it
 * holds, because that count is what the restart warning is about.
 */
import type { HostStatusDto } from "@corvi/contracts/api";

import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { localWorkerOptions, sessionsOf, workerRunning } from "@corvi/terminals/node/workers";
import { identityOfOptions, liveHostOwner } from "@corvi/workers/node/host-client";
import { identityOf, mismatches } from "@corvi/workers/node/host-identity";
import { presentStatus, statusOf } from "./status.ts";

const notRunning: HostStatusDto = { running: false, identity: null, stale: [] };

export const hostStatus = async (): Promise<HostStatusDto> => {
  const options = localWorkerOptions();
  const owner = liveHostOwner(options.socket);
  if (owner === undefined) return notRunning;
  const identity = identityOf(owner);
  const stale = mismatches(identityOfOptions(options), identity);
  if (stale.length === 0) return { running: true, identity, stale: [] };
  // Asking for the client adopts the host as it is — it never replaces one — so the counts below
  // are the ones a restart would end. A host that died between the two reads is not one to start
  // from a status read, so a missing socket ends the answer here.
  if (!workerRunning(LOCAL_WORKER)) return notRunning;
  const sessions = await sessionsOf(LOCAL_WORKER).catch(() => []);
  const live = sessions.filter((session) => session.alive);
  return {
    running: true,
    identity,
    stale,
    sessions: {
      live: live.length,
      // The status the presenter shows: the CLI store first, the host's own OSC parse otherwise.
      working: live.filter(
        (session) =>
          presentStatus(statusOf(session.id, session.incarnation), session.status)?.state === "working",
      ).length,
    },
  };
};
