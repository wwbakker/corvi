/**
 * A call's connection to the server: discovery, and the one client the call uses.
 *
 * The app picks a fresh port at each launch, so a call that outlives a restart has to find the
 * server again. The client stays the same object and the address behind it moves, so whatever
 * follows a wait goes to the new address too.
 */
import { makeCorviClient, type CorviClient } from "@corvi/client";

import { fetchAt } from "./address.ts";
import { clientProbe, isNamed, resolveServer, restartedServer, serverCandidates } from "./discovery.ts";

export type Connection = {
  readonly client: CorviClient;
  /** Look for the server again after a request reached none, and move the client to it when it is
   * certain which one it is (`restartedServer`). An address the caller named is never left. Never
   * throws: with no certain answer the client stays where it is. */
  readonly rediscover: () => Promise<void>;
};

export type ConnectInput = {
  /** `--server`. */
  readonly url?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The change the call acts on: discovery prefers the server that owns it. */
  readonly changeId?: string | undefined;
  /** Aborts every request of the client. */
  readonly signal?: AbortSignal | undefined;
};

/** Find the server and connect to it; throws a `CliFailure` when none, or no single one, answers. */
export const connect = async (input: ConnectInput): Promise<Connection> => {
  const { env, changeId, signal } = input;
  const candidates = (): ReturnType<typeof serverCandidates> =>
    serverCandidates({
      ...(input.url === undefined ? {} : { url: input.url }),
      ...(env.CORVI_URL === undefined ? {} : { envUrl: env.CORVI_URL }),
      env,
    });
  const found = await resolveServer({
    candidates: await candidates(),
    ...(changeId === undefined ? {} : { changeId }),
    probe: clientProbe(),
  });
  let address = found.url;
  const request = fetchAt(() => address);
  return {
    // With no base URL the client asks for a bare path, which goes to the address of the moment.
    client: makeCorviClient({
      baseUrl: "",
      fetch: (path, init) =>
        request(path, {
          ...init,
          // Cancelled by the caller, or by the request's own signal: whichever comes first.
          ...(signal === undefined
            ? {}
            : { signal: init?.signal == null ? signal : AbortSignal.any([init.signal, signal]) }),
        }),
    }),
    rediscover: async () => {
      if (isNamed(found)) return;
      const restarted = await restartedServer({
        candidates: await candidates(),
        ...(changeId === undefined ? {} : { changeId }),
        probe: clientProbe(),
      });
      if (restarted !== undefined) address = restarted.url;
    },
  };
};
