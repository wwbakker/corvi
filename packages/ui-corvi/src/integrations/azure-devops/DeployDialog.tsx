import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { Schema } from "effect";
import { useWorkspaceWireClient } from "../../app-root/sources/sources.ts";
import { moment } from "../../app-root/moment.ts";
import { Progress } from "../../app-root/ui/Progress.tsx";
import { aborted } from "../../app-root/api.ts";
import { deployTargetQuery } from "./serviceReads.ts";
import {
  BranchesResponseSchema,
  BuildableSchema,
  type BranchesResponse,
  type Buildable,
  type DeployTarget,
} from "@corvi/contracts/integrations/azure-devops";

export type { BranchesResponse, Buildable };

const buildablesSchema = Schema.mutable(Schema.Array(BuildableSchema));

/** What the row you clicked was offering: a version to promote or catch up with, where to, and
 * where the row saw that version already deployed — the dialog's only evidence for a version
 * outside the recent builds it reads. */
export type DeployPreset = {
  readonly version: string;
  readonly environment: string;
  readonly deployedTo: readonly string[];
};

/**
 * Starting a deploy: which version, and where to.
 *
 * The one irreversible thing on the Azure DevOps page, so it says what it is about to do in the
 * button rather than on it — `Deploy 20260901_… to production` — and the last environment is
 * marked as the one you cannot take back.
 *
 * Versions come from the service's own builds, newest first, with where each already is. The
 * server refuses to put a version on a later environment before an earlier one has it and
 * succeeded; the dialog says so before you click rather than after.
 *
 * Opening reads live: a row is up to half a minute old and this is the decision, not the display.
 * While a build is still running it keeps reading — the version appears on the tick that sees the
 * build finish — and stops as soon as nothing is running. A tick replaces the rows and nothing
 * else: the list updates in place under your pointer, and what you had picked stays picked.
 *
 * The pipeline's own version — the branch its definition is read from — is optional and inert: it
 * reads `default branch` and only a **Change** click fetches the branches. The default is what you
 * want almost always, and the list costs two CLI calls.
 */
export function DeployDialog({
  workspace,
  service,
  target,
  environments,
  preset,
  open,
  onClose,
  onStarted,
}: {
  /** The context these pipelines belong to. */
  workspace?: string;
  service: string | null;
  /** Where the page read this service: the deploy names it, so a target that changed since is
   * refused rather than deployed to. Null when the page could not tell. */
  target: DeployTarget | null;
  environments: readonly string[];
  /** What the row you clicked was offering: a version to promote, and where to. */
  preset?: DeployPreset;
  open: boolean;
  onClose: () => void;
  onStarted: (message: string) => void;
}): JSX.Element {
  const wire = useWorkspaceWireClient();
  const ref = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<Buildable[] | null>(null);
  const [version, setVersion] = useState<string>("");
  const [environment, setEnvironment] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "" is the pipeline's own default branch, i.e. no `--branch` on the run at all.
  const [pipelineBranch, setPipelineBranch] = useState<string>("");
  // null until the Change click asks: the list is not worth reading for a field nobody opened.
  const [branches, setBranches] = useState<BranchesResponse | null>(null);
  const [listing, setListing] = useState(false);
  // The versions read in flight, so a newer one — or closing the dialog — can cancel it. An answer
  // to a question nobody is asking any more must not replace the rows on screen.
  const reading = useRef<AbortController | null>(null);
  const listingBranches = useRef<AbortController | null>(null);

  /** What this service built, and where each version already is. `live` asks the server for that
   * answer now rather than the one it cached: the open is a decision, and a tick exists to see a
   * build finish. */
  const read = useCallback(
    (live: boolean): Promise<void> => {
      if (!service || !target) return Promise.resolve();
      reading.current?.abort();
      const ac = new AbortController();
      reading.current = ac;
      // Bound to the target the dialog deploys to: versions read from another project must not
      // become the choice for this one.
      const query = new URLSearchParams({
        ...(workspace ? { workspace } : {}),
        ...(live ? { refresh: "1" } : {}),
        ...deployTargetQuery(target),
      });
      return wire
        .request(
          "GET",
          `/ext/azure-devops/services/${encodeURIComponent(service)}/versions?${query}`,
          buildablesSchema,
          { signal: ac.signal },
        )
        .then((found) => {
          if (ac.signal.aborted) return;
          // A read that answered is news the last transient failure is over: the banner belongs to
          // the read that failed, not to the dialog.
          setError(null);
          setVersions(found);
          // The first one with a version, not the first row: a build still in progress is shown
          // but has nothing to select yet.
          setVersion((current) => current || (found.find((v) => v.version)?.version ?? ""));
        })
        .catch((e: Error) => {
          if (aborted(e) || ac.signal.aborted) return;
          setError(e.message);
        });
    },
    [service, target, wire, workspace],
  );

  /** The branches this pipeline's definition can be run from, read on the Change click. A failure
   * is kept beside the answer, not in the dialog's error banner: the field still works as a typed
   * one, and a list that could not be read is not the deploy's failure. */
  const loadBranches = useCallback((): void => {
    if (!service || !target || listing) return;
    listingBranches.current?.abort();
    const ac = new AbortController();
    listingBranches.current = ac;
    const query = new URLSearchParams({ ...(workspace ? { workspace } : {}), ...deployTargetQuery(target) });
    setListing(true);
    wire
      .request(
        "GET",
        `/ext/azure-devops/services/${encodeURIComponent(service)}/pipeline-branches?${query}`,
        BranchesResponseSchema,
        { signal: ac.signal },
      )
      .then((found) => {
        if (ac.signal.aborted) return;
        setBranches(found);
      })
      .catch((e: Error) => {
        if (aborted(e) || ac.signal.aborted) return;
        setBranches({ branches: [], error: e.message });
      })
      .finally(() => {
        if (!ac.signal.aborted) setListing(false);
      });
  }, [service, target, wire, workspace, listing]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    if (!open || !service) return;

    setError(null);
    setVersions(null);
    setVersion(preset?.version ?? "");
    setEnvironment(preset?.environment ?? environments[0] ?? "");
    // Every open starts on the default branch: it is right almost always, and a remembered
    // non-default one is how a release starts from the wrong YAML.
    setPipelineBranch("");
    setBranches(null);
    // Read at the moment it opens, not from the row: a row is up to half a minute old, and this
    // is the decision, not the display.
    void read(true);
    return () => {
      reading.current?.abort();
      reading.current = null;
      listingBranches.current?.abort();
      listingBranches.current = null;
    };
    // `preset` and `environments` are deliberately absent: both are fixed for one open, and the
    // parent rebuilds them on every render, so depending on them would re-read and reset the
    // dialog under the pointer. They are read once, when the open below picks the defaults.
  }, [open, service, wire, workspace, read]);

  // A build still running is the one thing that changes while the dialog is open, and it has no
  // version until it finishes. Nothing else is worth asking twice: the rows that are done are done.
  // `versions` is null until the opening read settles, so no tick can start before it.
  const running = (versions ?? []).some((v) => v.running === true);
  useEffect(() => {
    if (!open || !running) return;
    const timer = setInterval(() => void read(true), 10_000);
    return () => clearInterval(timer);
  }, [open, running, read]);

  // What is offered: the builds, plus whatever the row was already pointing at. A service whose
  // build pipeline is named differently — or has none — still has versions running somewhere,
  // and promoting one of those is the whole point of the button that opened this.
  const offered: Buildable[] =
    versions && preset?.version && !versions.some((v) => v.version === preset.version)
      ? [
          {
            runId: 0,
            buildNumber: "",
            version: preset.version,
            branch: "",
            // What the row saw, not what the click implied: a version can be newer than anything an
            // earlier environment holds, and the dialog must not offer it there as if it were.
            deployedTo: [...preset.deployedTo],
          },
          ...versions,
        ]
      : (versions ?? []);

  const index = environments.indexOf(environment);
  const previous = index > 0 ? environments[index - 1] : undefined;
  const chosen = versions && offered.find((v) => v.version === version);
  // The gate, said before the click: production gets what acceptance proved.
  const blocked =
    previous && chosen && !chosen.deployedTo.includes(previous)
      ? `${version} is not on ${previous} yet`
      : undefined;
  const last = index === environments.length - 1;

  const start = (): void => {
    if (!service || !target) return;
    setBusy(true);
    setError(null);
    const from = pipelineBranch.trim();
    wire
      .request(
        "POST",
        `/ext/azure-devops/services/${encodeURIComponent(service)}/deploy${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ""}`,
        Schema.Struct({ runId: Schema.Number }),
        { body: { version, environment, target, ...(from ? { branch: from } : {}) } },
      )
      .then(() => {
        onStarted(`deploying ${version} to ${environment}${from ? ` from ${from}` : ""}`);
        onClose();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <dialog ref={ref} className="wide" onClose={onClose}>
      <h3>Deploy {service}</h3>
      {error && <div className="error-banner">{error}</div>}

      <div className="row environments">
        {environments.map((name) => (
          <label key={name} className={environment === name ? "pick current" : "pick"}>
            <input
              type="radio"
              name="environment"
              checked={environment === name}
              onChange={() => setEnvironment(name)}
            />
            {name}
          </label>
        ))}
      </div>

      {!versions && <p className="hint">reading what the builds produced…</p>}
      <div className="versions">
        {offered.map((v) => (
          <label
            key={v.runId || v.version}
            className={v.running ? "pick building" : version === v.version ? "pick current" : "pick"}
          >
            <input
              type="radio"
              name="version"
              disabled={v.running}
              checked={!v.running && version === v.version}
              onChange={() => v.version && setVersion(v.version)}
            />
            {/* Still building: there is no version yet, so nothing here can be picked — it is
                shown so a build you are waiting on does not look like it fell off the list. */}
            <span className="what">{v.version ?? (v.running ? "building…" : "")}</span>
            {/* When it finished, beside what it is: a version string is not something you can
                check against your memory of what you merged, and a time is. */}
            {v.finishedAt && <span className="when">{moment(v.finishedAt)}</span>}
            {/* A build in flight gets the same bar the CI widget draws for a run: how far into
                the pipeline's usual duration this one already is. */}
            {v.running && v.startedAt && <Progress startedAt={v.startedAt} expectedMs={v.expectedMs} />}
            {/* Where it already is, coloured by how far it got: green once it has reached the
                last environment, amber while it is only part of the way. */}
            {v.deployedTo.length > 0 && (
              <span
                className={
                  v.deployedTo.includes(environments[environments.length - 1] ?? "")
                    ? "where state-ok"
                    : "where state-pending"
                }
              >
                on {v.deployedTo.join(" and ")}
              </span>
            )}
            <span className="detail">{[v.buildNumber, v.branch].filter(Boolean).join(" · ")}</span>
          </label>
        ))}
        {versions?.length === 0 && offered.length === 0 && (
          <p className="hint">no builds with a version — is there a build pipeline for this?</p>
        )}
      </div>

      {blocked && <p className="hint warn">{blocked}: deploy it there first.</p>}
      {!target && (
        <p className="hint warn">
          This page does not know which Azure DevOps organisation it was read from — set it in the settings.
        </p>
      )}

      {/* Where the pipeline's definition is read from. Inert until Change is pressed: the default
          branch is what you want almost always, and the list is two CLI calls. The build rows above
          already say `branch` — this control is named for what it chooses, not for the git word.
          Not a `<label>`: it holds a button and a select, and a wrapping label would name both of
          them after the whole field. */}
      <div className="pipeline-version">
        <span className="title">Pipeline version</span>
        {branches !== null && branches.branches.length > 0 ? (
          <select
            aria-label="pipeline version"
            value={pipelineBranch}
            onChange={(event) => setPipelineBranch(event.target.value)}
          >
            <option value="">
              default branch{branches.default === undefined ? "" : ` (${branches.default})`}
            </option>
            {branches.branches.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        ) : branches !== null ? (
          // The list could not be read, which is a repository this `gh` cannot see rather than a
          // reason to lose the field: the branch it would have offered can be typed.
          <input
            aria-label="pipeline version"
            value={pipelineBranch}
            placeholder="branch the pipeline is read from"
            onChange={(event) => setPipelineBranch(event.target.value)}
          />
        ) : (
          <div className="row">
            {/* Nothing to show but the answer the run gets when the field is left alone: the
                pipeline's own branch, which is not worth a CLI call to name. */}
            <span className="current">default branch</span>
            <button type="button" disabled={listing} onClick={loadBranches}>
              {listing ? "reading…" : "Change"}
            </button>
          </div>
        )}
        <small className="hint">
          {branches?.error ??
            (listing
              ? "reading the branches of the repository the pipeline is defined in…"
              : "the branch the pipeline definition is read from; the default is its own.")}
        </small>
      </div>

      <div className="dialog-actions">
        {pipelineBranch.trim() && <span className="from">from {pipelineBranch.trim()}</span>}
        <button onClick={onClose}>Cancel</button>
        <button
          className={last ? "danger" : "create"}
          disabled={busy || !version || !environment || Boolean(blocked) || !target}
          onClick={start}
        >
          {busy ? "Starting…" : `Deploy ${version || "…"} to ${environment}`}
        </button>
      </div>
    </dialog>
  );
}
