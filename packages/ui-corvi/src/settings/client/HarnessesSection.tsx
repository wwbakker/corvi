import { useHere } from "../../machines/here.ts";
import { type JSX, useEffect, useState } from "react";
import type { HarnessCatalogEntryDto, HarnessCatalogResponseDto } from "@corvi/contracts/harness-profiles";
import { apiClient } from "../../app-root/api.ts";
import { CheckField } from "./SettingsFields.tsx";
import type { SettingsScope } from "./settingsScope.ts";

/**
 * Harnesses: the programs a pane can run, whether each is installed on this machine, and whether
 * it is on in this scope. A workspace's list replaces this machine's, as Extensions does, so a workspace
 * can turn one off for itself, or back on.
 *
 * The list is the server's (`GET /api/harnesses`), never a list of names in the page. Turning one
 * off rides the draft (`disabledHarnesses`) and is written by the page's Save: from then on its
 * profiles are not offered there, and nothing starts it. A selection that names it already stays
 * shown, marked, so it can be changed. Installed is read fresh on each visit, on the PATH a pane
 * gets. The default is the default harness, or the first that can run when it cannot; the server
 * says which, as saved.
 */
/** What a harness does with skills, after its program: only what is worth knowing. */
const skillsNote = (skills: HarnessCatalogEntryDto["skills"]): string =>
  skills === "none"
    ? " Gets no Corvi skills."
    : skills === "corvi-keeps-own"
      ? " Gets Corvi's skills; its own stay on whatever a profile says."
      : "";

export function HarnessesSection({
  scope,
  savedWorkspaceId,
  revision,
}: {
  scope: SettingsScope;
  /** The workspace on screen when the server knows it (it is saved), whose saved settings decide
   * which harness is the default; undefined at this machine's level and for a workspace not saved yet, which
   * reads this machine's until it is. */
  savedWorkspaceId?: string;
  /** Changes on every read and save of the file: the catalog is asked again, so the default and its
   * note follow what was just saved. */
  revision: unknown;
}): JSX.Element {
  const here = useHere();
  const [catalog, setCatalog] = useState<HarnessCatalogResponseDto>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    // Only the latest request's answer lands: a quick switch between scopes must not show the
    // previous scope's catalog.
    let current = true;
    setCatalog(undefined);
    setError(undefined);
    apiClient.harnessProfiles
      .harnesses(savedWorkspaceId === undefined ? {} : { workspace: savedWorkspaceId })
      .then((answer) => {
        if (current) setCatalog(answer);
      })
      .catch((e: unknown) => {
        if (current) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      current = false;
    };
  }, [savedWorkspaceId, revision]);

  const own = scope.value("disabledHarnesses");
  // this machine's own list, or none off; a workspace's own list, or this machine's (draft edits included).
  // Read as the server reads it: trimmed, blanks dropped, so a hand-edited " claude " shows off and
  // a toggle writes the list clean.
  const disabled = (own ?? (scope.at === "global" ? [] : (scope.inherited("disabledHarnesses") ?? [])))
    .map((one) => one.trim())
    .filter((one) => one !== "");
  const toggle = (id: string, on: boolean): void => {
    const next = on ? disabled.filter((one) => one !== id) : [...disabled.filter((one) => one !== id), id];
    // At this machine's level, none off is the default: the key goes away, so the file stays a page of decisions.
    if (scope.at === "global" && next.length === 0) scope.drop("disabledHarnesses");
    else scope.set("disabledHarnesses", next);
  };

  return (
    <div className="form" aria-label="harnesses">
      <p className="hint">
        The programs a pane can run. One that is off, or not installed here, is not offered in the selectors,
        and nothing starts it; a shell pane still opens. Installed means its program is on the PATH
        Corvi&apos;s panes get.
      </p>
      {error !== undefined && <div className="error-banner">{error}</div>}
      {catalog === undefined && error === undefined && <p className="hint">Looking for the harnesses…</p>}
      {catalog?.defaultNote !== undefined && <p className="hint">{catalog.defaultNote}.</p>}
      {catalog?.harnesses.map((harness) => (
        <CheckField
          key={harness.id}
          label={`${harness.label}${harness.default ? " (default)" : ""}`}
          checked={!disabled.includes(harness.id)}
          hint={`${
            harness.installed
              ? `${harness.program} at ${harness.programPath ?? "?"}`
              : `Not installed: ${harness.program} is not on the PATH Corvi's panes get.`
          }${skillsNote(harness.skills)}`}
          onChange={(on) => toggle(harness.id, on)}
        />
      ))}
      {scope.at !== "global" && own !== undefined && (
        <small className="hint">
          <button type="button" className="link" onClick={() => scope.drop("disabledHarnesses")}>
            use {here.name}&apos;s
          </button>
        </small>
      )}
    </div>
  );
}
