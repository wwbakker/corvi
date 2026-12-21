import { useCallback, useEffect, useRef, useState } from "react";
import type { Schema } from "effect";
import { useWorkspaceWireClient } from "../../app-root/sources/sources.ts";
import { aborted } from "../../app-root/api.ts";
import {
  MainBuildResponseSchema,
  ServiceDeploymentsSchema,
  ServicesResponseSchema,
  autoDeployedApp,
  type Deployed,
  type DeployTarget,
  type MainBuildResponse,
  type Service,
  type ServicesResponse,
} from "@corvi/contracts/integrations/azure-devops";

/** Where a listed service deploys to: the listing's target and its deploy pipeline. Undefined when
 * the listing could not say which Azure DevOps it was read from. */
export const deployTargetOf = (listing: ServicesResponse, service: Service): DeployTarget | undefined =>
  listing.target ? { ...listing.target, pipelineId: service.pipeline.id } : undefined;

const sameDeployTarget = (a: DeployTarget | undefined, b: DeployTarget | undefined): boolean =>
  a?.organization === b?.organization && a?.project === b?.project && a?.pipelineId === b?.pipelineId;

/** A deploy target as the read routes take it, so the server answers only for that target. */
export const deployTargetQuery = (target: DeployTarget): Record<string, string> => ({
  organization: target.organization,
  project: target.project,
  pipelineId: String(target.pipelineId),
});

/** How often a row reads while something on it is deploying, and while nothing is. Watching a
 * deploy is the one thing this page is for; an idle row is a glance now and then. */
export const WATCHING = 10_000;
export const IDLE = 60_000;

/** How many reads the page has out at once. The browser allows six connections per origin, and
 * the event stream and a terminal may hold two of them: the page must not starve the rest of the
 * app, and the rows fill in table order rather than in whichever order six slow answers land. */
const CONCURRENT_READS = 4;

/** How often the page looks for rows whose cadence has come round. Each row keeps its own
 * cadence; this is only how precisely it is kept. */
const DUE_CHECK = 1_000;

/** Whether a service has a newest main build to ask for: it needs a build pipeline, which an
 * `*-app` service never has — its deploy pipeline builds. A service without one is never read
 * for it, and so never shows that a read is pending either. */
export const hasMainBuild = (service: Service): boolean =>
  service.build !== undefined && !autoDeployedApp(service.name);

/** One read of one row: the last answer, the last failure while the answer was being kept, and
 * when it was last heard from — success or not. */
export type RowRead<A> = {
  readonly value?: A;
  readonly error?: string;
  readonly readAt?: number;
};

/** What the page draws, and the two things it can ask for. */
export type ServiceReads = {
  readonly listing: ServicesResponse | undefined;
  /** Why there is no table: the list could not be read, or Azure DevOps said why. */
  readonly listError: string | undefined;
  readonly deployments: ReadonlyMap<string, RowRead<readonly Deployed[]>>;
  /** Only for services that can have one ({@link hasMainBuild}). */
  readonly mainBuilds: ReadonlyMap<string, RowRead<MainBuildResponse>>;
  /** A Refresh click's reads are still out. */
  readonly refreshing: boolean;
  /** When the oldest row on screen was last read, so the refresh control's age never flatters. */
  readonly updatedAt: number | undefined;
  /** The cadence of the fastest row: a deploy anywhere on the page is being watched. */
  readonly intervalMs: number;
  /** Read the list and every row live, in table order. */
  readonly refresh: () => void;
  /** Read one row's deployments live: a deploy was just started from it. */
  readonly rereadRow: (service: string) => void;
};

type ReadKind = "deployments" | "mainBuild";

/** A read waiting for a free connection. `live` asks the server for the answer now rather than
 * the cached one; `manual` is a Refresh click's, which the refresh control waits for. `seq` is its
 * place among the reads of its key, taken when it is asked for rather than when it is sent, so an
 * older read still out cannot paint over the one that replaced it while that one waits its turn. */
type Job = {
  readonly kind: "list" | ReadKind;
  readonly service: string;
  readonly seq: number;
  live: boolean;
  manual: boolean;
};

/** Deployments first, then the "New" labels, then nothing: the list itself jumps the queue,
 * because a row cannot be drawn without it. */
const LANES: readonly Job["kind"][] = ["list", "deployments", "mainBuild"];

const keyOf = (kind: Job["kind"], service: string): string => `${kind}:${service}`;

const setRead = <A>(
  reads: ReadonlyMap<string, RowRead<A>>,
  service: string,
  next: RowRead<A>,
): ReadonlyMap<string, RowRead<A>> => new Map(reads).set(service, next);

/**
 * The deployments page's reads: the list of services first, then each row's deployments, then
 * each row's newest default-branch build — a few at a time, in table order, so the table is drawn
 * at once and fills in row by row rather than waiting for its slowest pipeline.
 *
 * Every row keeps its own cadence: a row with something deploying reads every ten seconds, an
 * idle one every minute, and so does the list. Arriving is the moment you want the truth, so the
 * list's and each row's first read is live (`refresh=1`), and so is everything a Refresh click asks; a tick reads
 * what the server has cached.
 */
export function useServiceReads(workspace: string | undefined): ServiceReads {
  // The extension's routes live on the server that hosts the workspace: the local origin, or the
  // selected remote workspace's server through the gateway.
  const wire = useWorkspaceWireClient();
  const [listing, setListing] = useState<ServicesResponse | undefined>(undefined);
  const [listError, setListError] = useState<string | undefined>(undefined);
  const [listReadAt, setListReadAt] = useState<number | undefined>(undefined);
  const [deployments, setDeployments] = useState<ReadonlyMap<string, RowRead<readonly Deployed[]>>>(
    new Map(),
  );
  const [mainBuilds, setMainBuilds] = useState<ReadonlyMap<string, RowRead<MainBuildResponse>>>(new Map());
  const [manualOut, setManualOut] = useState(0);

  // The effect's own scheduler, so the page's buttons reach the one that is running rather than
  // starting a second one beside it. A ref, not state: the callbacks keep their identity.
  const scheduler = useRef<
    { readonly refresh: () => void; readonly rereadRow: (service: string) => void } | undefined
  >(undefined);

  // Restarted when the transport is retargeted or recovers, keeping what is on screen meanwhile:
  // the last answer stands while the outage banner explains. A workspace switch is a different
  // table, which is why the page keys its table by workspace rather than this hook clearing it.
  useEffect(() => {
    // A Refresh the previous scheduler was answering is not this one's to wait for: its reads were
    // cancelled with it.
    setManualOut(0);
    // Cancel on unmount: these requests are slow, and the browser only allows six at a time.
    const ac = new AbortController();
    let running = true;
    const queue: Job[] = [];
    let inFlight = 0;
    let services: readonly string[] = [];
    // What each row is about: the Azure DevOps and the deploy pipeline it was listed from. A row
    // listed again under another identity — the project changed, and has a service of the same
    // name — is a different row, and nothing the old one showed may stand in for it. Every row read
    // names it too, so the server refuses to answer for another target than the row's.
    let targets = new Map<string, DeployTarget | undefined>();
    // The services there is a main build to ask for ({@link hasMainBuild}).
    let withMainBuild = new Set<string>();
    // When each read last settled, and whether each row is deploying: what the cadence is decided
    // from. A key whose newest read is queued or in flight is not due again.
    const readAt = new Map<string, number>();
    const deploying = new Set<string>();
    const busy = new Set<string>();
    // The newest read asked for of each key, so an answer that belongs to an older read of the same
    // row cannot paint over a newer one: a Refresh and a tick may be out together.
    const sequence = new Map<string, number>();
    let manual = 0;
    let listedAt: number | undefined;

    const markManual = (delta: number): void => {
      manual += delta;
      if (running) setManualOut(manual);
    };

    const enqueue = (
      kind: Job["kind"],
      service: string,
      options: { live: boolean; manual: boolean },
    ): void => {
      const queued = queue.find((job) => job.kind === kind && job.service === service);
      if (queued) {
        // Already waiting: the stronger of the two asks wins, and it keeps its place in line.
        queued.live ||= options.live;
        if (options.manual && !queued.manual) {
          queued.manual = true;
          markManual(1);
        }
        return;
      }
      if (options.manual) markManual(1);
      const key = keyOf(kind, service);
      const seq = (sequence.get(key) ?? 0) + 1;
      sequence.set(key, seq);
      busy.add(key);
      queue.push({ kind, service, seq, ...options });
    };

    /** Every row's reads, in table order, for a row that has never been read: live, because a row
     * that has just appeared is a row being arrived at. */
    const enqueueRow = (service: string, options: { live: boolean; manual: boolean }): void => {
      enqueue("deployments", service, options);
      if (withMainBuild.has(service)) enqueue("mainBuild", service, options);
    };

    const nextJob = (): Job | undefined => {
      for (const lane of LANES) {
        const index = queue.findIndex((job) => job.kind === lane);
        if (index >= 0) return queue.splice(index, 1)[0];
      }
      return undefined;
    };

    const query = (live: boolean, target?: DeployTarget): string =>
      new URLSearchParams({
        ...(workspace ? { workspace } : {}),
        ...(live ? { refresh: "1" } : {}),
        ...(target ? deployTargetQuery(target) : {}),
      }).toString();

    const request = <A>(path: string, schema: Schema.Codec<A, unknown>): Promise<A> =>
      wire.request("GET", path, schema, { signal: ac.signal });

    /** Forget a row that left the table: its waiting reads, its cadence and what it showed — a
     * row that comes back is a row being arrived at again. */
    const forgetRow = (service: string): void => {
      for (let index = queue.length - 1; index >= 0; index--) {
        const job = queue[index]!;
        if (job.service !== service) continue;
        queue.splice(index, 1);
        if (job.manual) markManual(-1);
      }
      for (const kind of ["deployments", "mainBuild"] as const) {
        const key = keyOf(kind, service);
        readAt.delete(key);
        busy.delete(key);
        // Anything still out for it is overtaken by nothing, and must not land.
        sequence.set(key, (sequence.get(key) ?? 0) + 1);
      }
      deploying.delete(service);
      const without = <A>(reads: ReadonlyMap<string, RowRead<A>>): ReadonlyMap<string, RowRead<A>> => {
        if (!reads.has(service)) return reads;
        const next = new Map(reads);
        next.delete(service);
        return next;
      };
      setDeployments(without);
      setMainBuilds(without);
    };

    // The list's live read is the page opening and its Refresh: a pipeline just added shows up, and
    // an `az` that cannot be reached says so instead of hiding behind the cached list. A poll reads
    // it from the cache.
    const readList = (job: Job, current: () => boolean): Promise<void> =>
      request(`/ext/azure-devops/services?${query(job.live)}`, ServicesResponseSchema).then(
        (answer) => {
          if (!current()) return;
          setListing(answer);
          setListError(answer.error);
          const previous = targets;
          services = answer.services.map((s) => s.name);
          withMainBuild = new Set(answer.services.filter(hasMainBuild).map((s) => s.name));
          targets = new Map(answer.services.map((s) => [s.name, deployTargetOf(answer, s)]));
          for (const [service, target] of previous) {
            if (!sameDeployTarget(targets.get(service), target)) forgetRow(service);
          }
          // In the order of the table this answer draws. A Refresh reads every row again, live; a
          // row that has never been read is read now, live, because it is being arrived at.
          for (const service of services) {
            if (job.manual) enqueueRow(service, { live: true, manual: true });
            else if (!readAt.has(keyOf("deployments", service)) && !busy.has(keyOf("deployments", service))) {
              enqueueRow(service, { live: true, manual: false });
            }
          }
        },
        (e: Error) => {
          if (!current() || aborted(e)) return;
          setListError(e.message);
        },
      );

    /** `current` says whether this read still speaks for its row: an older read of the same row
     * finishing after a newer one has already been overtaken. */
    const readRow = (job: Job & { kind: ReadKind }, current: () => boolean): Promise<void> => {
      const service = encodeURIComponent(job.service);
      if (job.kind === "deployments") {
        return request(
          `/ext/azure-devops/services/${service}/deployments?${query(job.live, targets.get(job.service))}`,
          ServiceDeploymentsSchema,
        ).then(
          (answer) => {
            if (!current()) return;
            if (answer.environments.some((e) => e.state === "pending")) deploying.add(job.service);
            else deploying.delete(job.service);
            setDeployments((reads) =>
              setRead(reads, job.service, { value: answer.environments, readAt: Date.now() }),
            );
          },
          (e: Error) => {
            if (!current() || aborted(e)) return;
            setDeployments((reads) =>
              setRead(reads, job.service, {
                ...reads.get(job.service),
                error: e.message,
                readAt: Date.now(),
              }),
            );
          },
        );
      }
      return request(
        `/ext/azure-devops/services/${service}/main-build?${query(job.live, targets.get(job.service))}`,
        MainBuildResponseSchema,
      ).then(
        (answer) => {
          if (!current()) return;
          setMainBuilds((reads) => setRead(reads, job.service, { value: answer, readAt: Date.now() }));
        },
        (e: Error) => {
          if (!current() || aborted(e)) return;
          setMainBuilds((reads) =>
            setRead(reads, job.service, { ...reads.get(job.service), error: e.message, readAt: Date.now() }),
          );
        },
      );
    };

    const pump = (): void => {
      while (running && inFlight < CONCURRENT_READS) {
        const job = nextJob();
        if (!job) return;
        const key = keyOf(job.kind, job.service);
        inFlight += 1;
        const current = (): boolean => running && sequence.get(key) === job.seq;
        const read =
          job.kind === "list" ? readList(job, current) : readRow({ ...job, kind: job.kind }, current);
        void read.finally(() => {
          inFlight -= 1;
          if (!running) return;
          if (current()) {
            busy.delete(key);
            readAt.set(key, Date.now());
            if (job.kind === "list") {
              listedAt = Date.now();
              setListReadAt(listedAt);
            }
          }
          if (job.manual) markManual(-1);
          pump();
        });
      }
    };

    /** The rows whose cadence has come round, and the list's. */
    const enqueueDue = (): void => {
      const now = Date.now();
      const due = (key: string, every: number): boolean => {
        const at = readAt.get(key);
        return !busy.has(key) && at !== undefined && now - at >= every;
      };
      if (listedAt !== undefined && due(keyOf("list", ""), IDLE)) {
        enqueue("list", "", { live: false, manual: false });
      }
      for (const service of services) {
        if (due(keyOf("deployments", service), deploying.has(service) ? WATCHING : IDLE)) {
          enqueue("deployments", service, { live: false, manual: false });
        }
        if (withMainBuild.has(service) && due(keyOf("mainBuild", service), IDLE)) {
          enqueue("mainBuild", service, { live: false, manual: false });
        }
      }
      pump();
    };

    scheduler.current = {
      // The list first, and the rows once it has answered: in the order of the table the answer
      // draws, and without asking for a row that has just left it.
      refresh: () => {
        enqueue("list", "", { live: true, manual: true });
        pump();
      },
      rereadRow: (service) => {
        enqueue("deployments", service, { live: true, manual: false });
        pump();
      },
    };

    // The first read is deferred by a task, and only if this effect is still the live one: a
    // StrictMode mount runs the effect, cleans it up and runs it again, and an immediate first
    // read would be sent, aborted and paid for twice.
    const begin = setTimeout(() => {
      enqueue("list", "", { live: true, manual: false });
      pump();
    }, 0);
    const timer = setInterval(enqueueDue, DUE_CHECK);
    return () => {
      running = false;
      scheduler.current = undefined;
      ac.abort();
      clearTimeout(begin);
      clearInterval(timer);
    };
  }, [wire, workspace]);

  const refresh = useCallback((): void => scheduler.current?.refresh(), []);
  const rereadRow = useCallback((service: string): void => scheduler.current?.rereadRow(service), []);

  // The age of what is on screen is the age of its oldest row: a table whose rows are a minute old
  // is not "updated 2s ago" because its list was, and a table still filling in is not read yet.
  const rowsReadAt = (listing?.services ?? []).map((s) => deployments.get(s.name)?.readAt);
  const updatedAt =
    listReadAt === undefined || rowsReadAt.some((at) => at === undefined)
      ? undefined
      : rowsReadAt.reduce<number>((oldest, at) => Math.min(oldest, at ?? oldest), listReadAt);
  const watching = [...deployments.values()].some((read) =>
    (read.value ?? []).some((e) => e.state === "pending"),
  );

  return {
    listing,
    listError,
    deployments,
    mainBuilds,
    refreshing: manualOut > 0,
    updatedAt,
    intervalMs: watching ? WATCHING : IDLE,
    refresh,
    rereadRow,
  };
}
