/** The machines of a source's server, kept as they are: read again on the server's word, and now and then
 * for what has none (a cooldown that ends, a machine that connects). */
import { useCallback, useEffect, useRef, useState } from "react";

import type { CorviClient } from "@corvi/client";
import type { EventNameDto } from "@corvi/contracts/events";
import type { MachinesResponseDto } from "@corvi/contracts/machines";

import { useSourceEvents } from "../app-root/events.ts";
import { gateFailureOf } from "../app-root/sources/sourceOwner.ts";
import { useSourceAvailability, useSourceClient } from "../app-root/sources/sources.ts";

/** The queue, and a session that opens, ends, or changes state. */
const RELEVANT: readonly EventNameDto[] = ["pools", "windows", "changes"];
const EVERY_MS = 5000;

export type MachinesNow = {
  readonly read: MachinesResponseDto | undefined;
  readonly error: string | undefined;
  /** Its server cannot be reached now. */
  readonly blocked: boolean;
  /** When `read` was answered. */
  readonly now: number;
  readonly refresh: () => Promise<void>;
  /** Do something that answers the machines as they are after it; whether it was done. */
  readonly act: (ask: (client: CorviClient) => Promise<MachinesResponseDto>) => Promise<boolean>;
};

export const useMachines = (source: string): MachinesNow => {
  const client = useSourceClient(source);
  const { status, generation } = useSourceAvailability(source);
  const blocked = status._tag !== "available";
  const [read, setRead] = useState<MachinesResponseDto>();
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  // The newest answer wins: an older one that comes late would show what was started as waiting.
  const seq = useRef(0);
  const take = useCallback(async (ask: () => Promise<MachinesResponseDto>): Promise<boolean> => {
    const mine = ++seq.current;
    try {
      const answer = await ask();
      if (mine === seq.current) {
        setRead(answer);
        setError(undefined);
        setNow(Date.now());
      }
      return true;
    } catch (cause) {
      // The banner explains a server that cannot be reached, not this.
      if (mine === seq.current && gateFailureOf(cause) === undefined)
        setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  }, []);
  /** What a person's click was refused for stays until the next click, whatever is read after it. */
  const [refused, setRefused] = useState<string>();
  const refresh = useCallback(async (): Promise<void> => {
    if (!blocked) await take(() => client.machines.list());
  }, [client, blocked, generation, take]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), EVERY_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  useSourceEvents(source, RELEVANT, () => void refresh());
  const cooling = read?.machines.some(({ pools }) =>
    pools.some(({ sessions }) => sessions.some((one) => one.coolingUntil !== undefined)),
  );
  useEffect(() => {
    if (cooling !== true) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [cooling]);
  const act = useCallback<MachinesNow["act"]>(
    async (ask) => {
      setRefused(undefined);
      let why: string | undefined;
      const done = await take(() =>
        ask(client).catch((cause: unknown) => {
          why = cause instanceof Error ? cause.message : String(cause);
          throw cause;
        }),
      );
      if (!done) {
        setRefused(why);
        await refresh();
      }
      return done;
    },
    [client, take, refresh],
  );
  return { read, error: refused ?? error, blocked, now, refresh, act };
};
