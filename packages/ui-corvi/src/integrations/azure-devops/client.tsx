import { type JSX, useEffect, useState } from "react";
import type { PageComponent } from "../client.tsx";
import { moment } from "../../app-root/moment.ts";
import { ago } from "../../domain/time.ts";
import { duration, Progress } from "../../app-root/ui/Progress.tsx";
import { RefreshIcon } from "../../app-root/ui/icons.tsx";
import { DeployDialog, type DeployPreset } from "./DeployDialog.tsx";
import { hasMainBuild, useServiceReads, type RowRead } from "./serviceReads.ts";
import {
  autoDeployedApp,
  comparedWithMain,
  type Deployed,
  type DeployTarget,
  type MainBuildResponse,
  type Service,
} from "@corvi/contracts/integrations/azure-devops";
import { PageChrome } from "../../app-root/ui/PageChrome.tsx";

export type { Deployed, Service };

/**
 * The header's refresh control: what was last read, how old that is, and the button that reads it
 * again.
 *
 * The age has a clock of its own — one second, one small component — because the table under it
 * must not re-render every second for a tooltip, and because an age frozen at the last poll is a
 * tooltip that lies the moment you hover it.
 */
function RefreshControl({
  refreshing,
  updatedAt,
  intervalMs,
  onRefresh,
}: {
  refreshing: boolean;
  updatedAt: number | undefined;
  intervalMs: number;
  onRefresh: () => void;
}): JSX.Element {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const age = updatedAt === undefined ? "not read yet" : `updated ${duration(now - updatedAt)} ago`;
  // The button is disabled for a reason only the button knows: a second click would only start
  // another read beside the first one, and there is nothing to queue it behind.
  return (
    <button
      type="button"
      className={refreshing ? "refresh refreshing" : "refresh"}
      aria-label="Refresh"
      // `aria-disabled`, not `disabled`: a real disabled button drops focus and stops showing its
      // own tooltip, which is the one thing this control exists to say.
      aria-disabled={refreshing}
      title={`${age} · refreshing every ${duration(intervalMs)}`}
      onClick={() => {
        if (!refreshing) onRefresh();
      }}
    >
      <RefreshIcon title="Refresh" />
    </button>
  );
}

/**
 * What is deployed where: one row per service, one column per environment.
 *
 * Not part of a change, and deliberately so — you deploy a service's build, and which change
 * produced it is a separate question. "What is on accept?" gets asked before a release and
 * during an incident, when there is no change open to ask it from.
 *
 * The state shown is Azure DevOps's own: a deploy run records the version and the environment
 * it was given, and the newest run per environment is the truth about that environment.
 *
 * What is on screen is kept current rather than looked at, and arrives row by row: the table is
 * drawn as soon as the services are known, and each row fills in on its own (`useServiceReads`).
 * Keyed by workspace, so another workspace's table starts empty rather than from this one's rows.
 */
export function AzureDevopsPage({ workspace }: { workspace?: string }): JSX.Element {
  return <DeploymentsTable key={workspace ?? ""} workspace={workspace} />;
}

function DeploymentsTable({ workspace }: { workspace?: string }): JSX.Element {
  const reads = useServiceReads(workspace);
  const [notice, setNotice] = useState<string | null>(null);
  // The target is taken when the dialog opens, not read again while it is open: a later read of
  // the list that names another project must not move a deploy somebody is already looking at.
  const [deploying, setDeploying] = useState<{
    service: string;
    preset?: DeployPreset;
    target: DeployTarget | null;
  } | null>(null);

  const services = reads.listing?.services;
  // Where a deploy goes is what the page read: the server refuses one whose target has changed.
  const target = reads.listing?.target;
  const columns = reads.listing?.environments ?? [];
  const error = reads.listError;

  return (
    <div className="page">
      <PageChrome title="Azure DevOps">
        <RefreshControl
          refreshing={reads.refreshing}
          updatedAt={reads.updatedAt}
          intervalMs={reads.intervalMs}
          onRefresh={reads.refresh}
        />
      </PageChrome>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      {!services && !error && <p className="hint">loading…</p>}
      {services && services.length === 0 && !error && <p className="hint">no deploy pipelines found</p>}
      {services && services.length > 0 && (
        <table className="table deployments">
          <thead>
            <tr>
              <th>Service</th>
              {columns.map((name) => (
                <th key={name}>{name}</th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {services.map((service) => (
              <ServiceRow
                key={service.name}
                service={service}
                columns={columns}
                deployments={reads.deployments.get(service.name)}
                mainBuild={reads.mainBuilds.get(service.name)}
                onDeploy={(preset) =>
                  setDeploying({
                    service: service.name,
                    ...(preset ? { preset } : {}),
                    target: target ? { ...target, pipelineId: service.pipeline.id } : null,
                  })
                }
              />
            ))}
          </tbody>
        </table>
      )}
      <DeployDialog
        workspace={workspace}
        service={deploying?.service ?? null}
        target={deploying?.target ?? null}
        environments={columns}
        preset={deploying?.preset}
        open={deploying !== null}
        onClose={() => setDeploying(null)}
        onStarted={(message) => {
          setNotice(message);
          setTimeout(() => setNotice(null), 8000);
          // Read now: what the run we just started changes is this row's answer, and it is live
          // for exactly that reason.
          if (deploying) reads.rereadRow(deploying.service);
        }}
      />
      <p className="hint">
        The newest run per environment, as Azure DevOps recorded it — including one that failed, which leaves
        the previous version running and says so. <em>New</em> marks an environment behind the newest build of
        the default branch.
      </p>
    </div>
  );
}

/**
 * One service: what each environment holds, and the deploys the row is asking for.
 *
 * Until its own read answers the row says so rather than pretending to be empty; a read that
 * fails is said in the row, so one pipeline Azure will not answer for does not take the page's
 * banner from the rest.
 */
function ServiceRow({
  service,
  columns,
  deployments,
  mainBuild,
  onDeploy,
}: {
  service: Service;
  columns: readonly string[];
  deployments: RowRead<readonly Deployed[]> | undefined;
  mainBuild: RowRead<MainBuildResponse> | undefined;
  onDeploy: (preset?: DeployPreset) => void;
}): JSX.Element {
  const environments = deployments?.value;
  // The `*-app` pipelines deploy to the first environment on every merge, on their own — nothing
  // here decides that, so the generic button offering to is a lie for them. Only promoting what
  // accept already proved to the next environment applies.
  const autoDeployed = autoDeployedApp(service.name);

  if (!environments) {
    return (
      <tr>
        <td>{service.name}</td>
        <td colSpan={columns.length} className={deployments?.error ? "row-error" : "row-loading"}>
          {deployments?.error ?? "loading…"}
        </td>
        <td className="actions">{!autoDeployed && <button onClick={() => onDeploy()}>Deploy…</button>}</td>
      </tr>
    );
  }

  // Cells follow the headings, not the order the row's own answer listed them in: the two are read
  // separately, and a column must never show another environment's version.
  const byEnvironment = new Map(environments.map((e) => [e.environment, e]));
  const cells = columns.map((name) => byEnvironment.get(name));
  // Environments that hold different versions are the thing you are looking for: production
  // behind acceptance is normal, and knowing by how much is the point.
  const versions = new Set(cells.map((e) => e?.version ?? ""));
  // The next environment that has not got what the one before it has: the promotion this row is
  // asking for, if it is asking for one.
  const promoteAt = cells.findIndex((e, i) => {
    const before = cells[i - 1];
    return e !== undefined && before?.state === "ok" && before.version && before.version !== e.version;
  });
  /** Where the row saw `version` settled: the dialog's evidence for a version it does not list. */
  const deployedTo = (version: string): readonly string[] =>
    cells.flatMap((e) => (e?.state === "ok" && e.version === version ? [e.environment] : []));
  const promote = cells[promoteAt];
  const promoted = cells[promoteAt - 1]?.version;
  const promotion: DeployPreset | undefined =
    promote && promoted
      ? { version: promoted, environment: promote.environment, deployedTo: deployedTo(promoted) }
      : undefined;
  const withMainBuild = hasMainBuild(service);

  return (
    <tr className={versions.size > 1 ? "differs" : ""}>
      <td>
        {service.name}
        {/* What is shown is the last answer; the read after it failed, and saying so keeps the
            row from passing for current. */}
        {deployments?.error && (
          <span className="read-failed" title={deployments.error}>
            read failed
          </span>
        )}
      </td>
      {cells.map((e, i) =>
        e === undefined ? (
          <td key={columns[i]}>
            <span className="version">—</span>
          </td>
        ) : (
          <td key={e.environment}>
            <span className={`dot ${e.state}`} />
            {e.url ? (
              <a href={e.url} target="_blank" rel="noreferrer" title={mainNote(e, mainBuild, withMainBuild)}>
                {e.version ?? "—"}
              </a>
            ) : (
              <span className="version" title={mainNote(e, mainBuild, withMainBuild)}>
                {e.version ?? "—"}
              </span>
            )}
            {withMainBuild && e.version && (
              <MainMark
                deployed={e}
                mainBuild={mainBuild}
                onCatchUp={(version) =>
                  onDeploy({ version, environment: e.environment, deployedTo: deployedTo(version) })
                }
              />
            )}
            {/* When, and how it went. Hidden on a narrow window: the version and its colour are the
              row, this is the footnote — and the exact time is a hover away, for when "4d ago" is
              not precise enough. */}
            <span className="detail" title={e.at ? moment(e.at) : undefined}>
              {e.detail}
            </span>
            {/* A deploying environment says how far along it is, whether or not the pipeline has an
              estimate to measure it against — an unknown bar is still the truth about a deploy
              that is going. The bar only: the cell has a version and a footnote to hold too, so
              the elapsed and typical times are the bar's own tooltip. */}
            {e.state === "pending" && e.at && <Progress startedAt={e.at} expectedMs={e.expectedMs} />}
          </td>
        ),
      )}
      <td className="actions">
        {/* The promotion the row is already asking for, spelled out, and the general case
            behind it. */}
        {promotion && <button onClick={() => onDeploy(promotion)}>Promote to {promotion.environment}</button>}
        {!autoDeployed && <button onClick={() => onDeploy()}>Deploy…</button>}
      </td>
    </tr>
  );
}

/**
 * What the version's own tooltip says about main when there is no label: why there is none. A
 * cell with no label otherwise looks the same whether it is up to date, ahead, not comparable or
 * still being checked.
 */
function mainNote(
  deployed: Deployed,
  mainBuild: RowRead<MainBuildResponse> | undefined,
  withMainBuild: boolean,
): string | undefined {
  const main = mainBuild?.value;
  if (!withMainBuild || !deployed.version || mainBuild?.error || !main) return undefined;
  const newest = main.newest;
  if (!newest) return "no build of the default branch to compare with";
  const of = `${newest.branch} (${newest.version})`;
  switch (comparedWithMain(deployed, main)) {
    case "current":
      return `up to date with ${of}`;
    case "ahead":
      return `newer than ${of}`;
    case "unknown":
      return `cannot tell whether this is behind ${of}`;
    case "behind":
    case "nothing":
      return undefined;
  }
}

/**
 * The cell's answer about main, in the place the label goes, so the row does not move when it
 * arrives: a faint placeholder while the newest main build is being read, a `?` when it could not
 * be, and **New** when the environment is behind it. Nothing at all when there is nothing newer —
 * the version's tooltip says why ({@link mainNote}).
 */
function MainMark({
  deployed,
  mainBuild,
  onCatchUp,
}: {
  deployed: Deployed;
  mainBuild: RowRead<MainBuildResponse> | undefined;
  onCatchUp: (version: string) => void;
}): JSX.Element | null {
  // A label from an answer whose refresh failed is not offered: it would invite a deploy on what
  // main had when it was last heard from.
  if (mainBuild?.error) {
    const said = `could not read the newest main build: ${mainBuild.error}`;
    return (
      <span className="main-mark failed" title={said} aria-label={said}>
        ?
      </span>
    );
  }
  const main = mainBuild?.value;
  if (!main) {
    const said = "checking the newest main build";
    return (
      <span className="main-mark checking" title={said} aria-label={said}>
        …
      </span>
    );
  }
  const newest = main.newest;
  if (!newest || comparedWithMain(deployed, main) !== "behind") return null;
  // Behind the newest default-branch build: the label is the shortcut to catching up, so it opens
  // the dialog on that version and this environment — the promotion gate still applies there.
  return (
    <button
      type="button"
      className="new-build"
      title={`${newest.version} on ${newest.branch}${newest.finishedAt ? `, built ${ago(newest.finishedAt)}` : ""} — deploy it to ${deployed.environment}`}
      onClick={() => onCatchUp(newest.version)}
    >
      New
    </button>
  );
}

/** The page, as the page's PageHost renders it. */
export const page: PageComponent = AzureDevopsPage;
