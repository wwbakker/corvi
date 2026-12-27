import { type JSX, useEffect, useRef, useState } from "react";
import type { Change, Created, Selection } from "../app-root/api.ts";
import { useSourceAvailability, useSourceClient } from "../app-root/sources/sources.ts";
import { gateFailureOf } from "../app-root/sources/sourceOwner.ts";
import { type StepInfo } from "../integrations/client.tsx";
import { ReposField } from "../workspace/client/ReposField.tsx";
import { addRepository, patchRepository, removeRepository } from "../workspace/client/selections.ts";
import type { Workspace } from "../workspace/client/workspaces.ts";
import {
  planPatch,
  projectIn,
  seedPatch,
  stepContext,
  toChangeDraft,
  type Draft,
  type DraftPatch,
} from "./draft.ts";
import { byArchive } from "../projects/model.ts";
import { useProjects } from "../projects/useProjects.ts";
import { firstHeading, firstHeadingRange } from "./plan.ts";
import { MarkdownEditor, type MarkdownEditorKeyboard } from "../editor/client/CodeEditor.tsx";
import {
  useLeaderActive,
  useLeaderConfirm,
  useLeaderGroup,
  type LeaderEntry,
} from "../app-root/keyboard/leader.tsx";
import { isConfirmChord, modalOpen } from "../app-root/keyboard/confirmShortcut.ts";
import { StepField } from "./fields.tsx";
import { rememberedStartAgent, rememberStartAgent } from "../app-root/startAgentPref.ts";
import { offeredHarnessProfiles } from "../harnesses/offered.ts";

/**
 * The "Create change" wizard: one screen, the plan on the left and everything else on the right.
 *
 * The left half is PLAN.md's starting text in the Markdown editor, seeded from the plan template
 * and named by its first heading. The right half is the sections the old step tabs held, one
 * after another: each extension step collapsed to its pick (a read-only field with an "Edit…"
 * that opens the step's own browser in a dialog), the change's details, the repositories as a
 * small list with the same kind of edit button, and then the steps that want the repositories.
 * The steps are the extensions': asked of the server for the context in hand (`/api/wizard`),
 * rendered through StepHost, and the core owns none of the opinions.
 */
export function Wizard({
  workspaces,
  workspace,
  draft,
  onChange,
  onCreated,
  onDiscard,
}: {
  /** The contexts there are to choose from. */
  workspaces: readonly Workspace[];
  /** The context the switcher is on. A specific one is prefilled and fixed — the switcher
   * decides, and changing it changes this wizard with it. Undefined, which is what "All work"
   * means, leaves the choice to the wizard. */
  workspace?: string;
  /** The form so far, owned by the App so that leaving this page does not lose it. Every field
   * the wizard would otherwise keep in `useState` is in here. */
  draft: Draft;
  /** One patch to the draft; the App applies it to what it holds. */
  onChange: (patch: DraftPatch) => void;
  onCreated: (change: Change, provision: Created["provision"], source: string) => void;
  /** Throw the draft away: nothing is written until "Create idea". */
  onDiscard: () => void;
}): JSX.Element {
  const { id, branch, plan, repos, picks, branchTouched } = draft;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [harnesses, setHarnesses] = useState<readonly { key: string; label: string; problem?: string }[]>([]);
  const [choicesFailed, setChoicesFailed] = useState(true);

  // The change's context. The switcher's choice wins while it names one; "All work" hands the
  // decision to the wizard, which keeps its own — defaulting to the first context, which is
  // what the server would assume anyway.
  const chosen = workspace ?? draft.picked ?? workspaces[0]?.id;
  // A context on another server is created in on that server: every read — the step spec, the
  // repository browser, a provider's own board — and the create itself go through the gateway
  // client for it, and the wire names ITS id for the workspace (`remote.workspace`), never this
  // client's local id. A local context is the same with the local origin and its own id.
  const remote = workspaces.find((w) => w.id === chosen)?.remote;
  const source = remote ? (chosen ?? "") : "";
  const wireWorkspace = remote?.workspace ?? chosen;
  const client = useSourceClient(source);
  // Creating in an unavailable remote cannot succeed: say so at the control rather than at the
  // end. A local context (source "") is never blocked.
  const availability = useSourceAvailability(source);
  const createBlocked = availability.status._tag !== "available";
  const createGeneration = availability.generation;

  // The projects the change can belong to: those of the workspace it is made in.
  const { projects } = useProjects({
    client,
    source,
    target: wireWorkspace === undefined ? {} : { workspace: wireWorkspace },
    wanted: !createBlocked,
  });
  const project = projectIn(draft, chosen);
  const { open: openProjects } = byArchive(projects ?? []);

  // Which steps this context has, and the plan template in effect there. Asked of the server,
  // because that is where the extensions, their enablement and the settings are known; asked
  // again whenever the context changes, which is why a context without Jira simply has no Jira
  // section.
  const [steps, setSteps] = useState<StepInfo[]>();
  const [template, setTemplate] = useState<string>();
  const [workflows, setWorkflows] = useState<{
    readonly list: readonly { readonly key: string; readonly id: string; readonly label: string }[];
    readonly fallback: string;
  }>({ list: [], fallback: "" });
  /** The workspace's `defaultWorkflow`, named by key or id — a legacy `builtin:<id>` names the id,
   * as the server resolves it. */
  const isFallback = (entry: { readonly key: string; readonly id: string }): boolean => {
    const fallback = workflows.fallback.startsWith("builtin:")
      ? workflows.fallback.slice("builtin:".length)
      : workflows.fallback;
    return fallback !== "" && (entry.key === fallback || entry.id === fallback);
  };
  useEffect(() => {
    // A checking/unavailable workspace is not asked; the recovery/generation deps re-run this,
    // and the banner (not a red error) says why nothing is here yet.
    if (createBlocked) return;
    let alive = true;
    setSteps(undefined);
    client.wizard
      .spec(wireWorkspace)
      .then((found) => {
        if (!alive) return;
        setSteps(found.steps);
        setTemplate(found.planTemplate);
        setWorkflows({ list: found.workflows ?? [], fallback: found.defaultWorkflow ?? "" });
      })
      .catch((e: unknown) => {
        // A gate transition (checking/stale/uncertain) is the availability banner's story, not
        // an error the wizard must shout about.
        if (alive && gateFailureOf(e) === undefined) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [wireWorkspace, client, createBlocked, createGeneration]);

  // The template fills a fresh draft's plan once — while it is still empty — and never rewrites
  // the text you have. Its heading is the one a picked issue may replace (draft.ts).
  useEffect(() => {
    if (template === undefined || draft.planSeeded) return;
    onChange((d) => (d.planSeeded ? {} : seedPatch(d, template)));
  }, [template, draft.planSeeded, onChange]);

  const issueSteps = (steps ?? []).filter((s) => s.phase === "issue");
  const repoSteps = (steps ?? []).filter((s) => s.phase === "repos");

  const planKeyboard = useRef<MarkdownEditorKeyboard | null>(null);
  // A new idea opens on its plan: the keyboard in the editor and the selection on the heading
  // that names the change. While that heading is still the template's its text is selected, so the
  // first thing typed replaces the placeholder; a title you wrote yourself is left alone, with the
  // caret at its end. Nothing before the template has seeded the draft: the document is empty then
  // and about to be replaced under the caret.
  const heading = draft.planSeeded ? firstHeadingRange(plan) : null;
  const initialFocus = !draft.planSeeded
    ? undefined
    : heading === null
      ? { from: 0 }
      : firstHeading(plan) === draft.headingSeed
        ? { from: heading.from, to: heading.to }
        : { from: heading.to };

  // The wizard's own controls, in the order they read: create, discard, the plan, then each
  // section's Edit… (app-root/keyboard/leader.tsx). The plan is a target that puts the caret in it rather
  // than one that clicks the frame around it.
  const createRef = useRef<HTMLButtonElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  const planFrame = useRef<HTMLDivElement>(null);
  const sectionsRef = useRef<HTMLDivElement>(null);
  const sectionEdits = (): readonly LeaderEntry[] => {
    const sections = sectionsRef.current;
    return sections === null
      ? []
      : [...sections.querySelectorAll<HTMLElement>("[data-leader-edit]")].map((element) => ({
          kind: "target" as const,
          element,
        }));
  };
  // The view row's keys, the same positions the change page uses: the wizard and a change page are
  // never mounted together.
  useLeaderGroup("wizard", "asdfghjkl", () => [
    // The header's buttons carry their label to the corner: their keys sit above it, where the row's
    // own space is, rather than on the last letter.
    { kind: "target", element: createRef.current, align: "above" },
    { kind: "target", element: discardRef.current, align: "above" },
    {
      kind: "target",
      element: planFrame.current,
      run: () => planKeyboard.current?.focus(),
    },
    ...sectionEdits(),
  ]);

  const creatable = id.trim() !== "" && !busy && !createBlocked;
  // Added as a worktree off the remote default with the change's branch; both are changed per
  // repository afterwards.
  const addRepo = (path: string): void => onChange({ repos: addRepository(repos, path) });
  const removeRepo = (path: string): void => onChange({ repos: removeRepository(repos, path) });
  const changeRepo = (path: string, patch: Partial<Selection>): void =>
    onChange({ repos: patchRepository(repos, path, patch) });

  // The plan's heading is the title's one-way source: typing it moves the title, and with it the
  // id and the branch — until you edit either by hand, after which they are yours. A picked
  // issue claims all three (draft.ts).
  const editPlan = (text: string): void => onChange((d) => planPatch(d, text));
  const editId = (value: string): void =>
    onChange({ id: value, idTouched: true, ...(branchTouched ? {} : { branch: value }) });
  const editBranch = (value: string): void => onChange({ branch: value, branchTouched: true });

  useEffect(() => {
    // Discovery for the wizard's scope, plus the harnesses its chosen repositories carry: a
    // repository harness is selectable the moment the repository is.
    client.harnessProfiles
      .choices({
        ...(wireWorkspace === undefined ? {} : { workspace: wireWorkspace }),
        // A worktree carries every committed file; the server offers only harness profile files tracked
        // in the source repository, so a committed harness is selectable and an untracked one is
        // not promised.
        repositories: repos.map((repo) => repo.path),
        trackedRepositories: repos.filter((repo) => repo.location === "new").map((repo) => repo.path),
      })
      .then((listed) => {
        const entries = offeredHarnessProfiles(listed.harnessProfiles)
          .map((entry) => ({
            key: entry.key,
            label: `${entry.label} (${entry.source})`,
            ...(entry.problem === undefined ? {} : { problem: entry.problem }),
          }))
          .sort((left, right) => left.label.localeCompare(right.label));
        setChoicesFailed(false);
        setHarnesses(entries);
        // A repository flipping to a fresh worktree drops its harnesses from the list; a selection
        // that left it must not be created and then fail at launch.
        if (
          draft.userHarnessProfile !== undefined &&
          !entries.some((entry) => entry.key === draft.userHarnessProfile)
        ) {
          onChange({ userHarnessProfile: undefined });
        }
        if (
          draft.subagentHarnessProfile !== undefined &&
          !entries.some((entry) => entry.key === draft.subagentHarnessProfile)
        ) {
          onChange({ subagentHarnessProfile: undefined });
        }
      })
      .catch(() => {
        setChoicesFailed(true);
        setHarnesses([]);
      });
  }, [
    client,
    wireWorkspace,
    repos.map((repo) => `${repo.path}:${repo.location}`).join("|"),
    draft.userHarnessProfile,
    draft.subagentHarnessProfile,
    onChange,
  ]);

  // The workflow the change will start on, as the select shows it ("" is none), and whether an
  // agent starts on it: never without one to follow.
  const workflowChoice = draft.workflow ?? workflows.list.find((entry) => isFallback(entry))?.key ?? "";
  const startAgent = workflowChoice !== "" && (draft.startAgent ?? rememberedStartAgent("create", chosen));

  const create = (): void => {
    // The choices may have changed under the form (a repository became a worktree); re-verify
    // before writing a change whose harness would not resolve. A failed fetch cannot verify
    // anything, so the choice is kept and the create is allowed; a key that left an available
    // list is refused.
    if (
      !choicesFailed &&
      ((draft.userHarnessProfile !== undefined &&
        !harnesses.some((entry) => entry.key === draft.userHarnessProfile && entry.problem === undefined)) ||
        (draft.subagentHarnessProfile !== undefined &&
          !harnesses.some(
            (entry) => entry.key === draft.subagentHarnessProfile && entry.problem === undefined,
          )))
    ) {
      setError("the chosen harness is no longer available here: pick another");
      return;
    }
    setBusy(true);
    setError(null);
    // What was chosen, as it is sent: a box left unoffered (no workflow) chose nothing.
    if (workflowChoice !== "" && draft.startAgent !== undefined)
      rememberStartAgent("create", chosen, startAgent);
    client.changes
      .create(toChangeDraft({ ...draft, startAgent }, wireWorkspace, project))
      .then((created) => onCreated(created.change, created.provision, source))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  // Ctrl+Enter creates the idea once it can be created, from anywhere on the page. It is taken
  // ahead of the plan editor: CodeMirror binds Mod-Enter to `insertBlankLine`, and a key that
  // both edited the plan and created the change would create the text from before the edit. A
  // dialog's own Ctrl+Enter (confirmShortcut) is that dialog's, so an open one is never the
  // wizard's.
  const latest = useRef({ creatable, create });
  latest.current = { creatable, create };
  const leaderActive = useLeaderActive();
  // With the keycaps up the mode offers the chord to the page; only when it can create.
  useLeaderConfirm(creatable ? () => latest.current.create() : null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!isConfirmChord(event)) return;
      // While the keycaps are up, the leader owns the chord and calls the create this file
      // registered with it. This listener is the mode-off case, and only that: one owner per
      // state, whatever order the two listeners were registered in.
      if (leaderActive) return;
      if (modalOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (latest.current.creatable) latest.current.create();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [leaderActive]);

  /** What the steps share, built from the draft: their prefill, the repositories picked so far,
   * their pick's place in the form, and their own slot of the creation record. The workspace is
   * the one to name on the wire — the remote's own id for a remote context. */
  const ctx = stepContext(draft, wireWorkspace, onChange);
  const title = firstHeading(plan);

  return (
    <div className="wizard">
      <header>
        <h2>New idea</h2>
        <span className="spacer" />
        {/* Creating is possible once the required field is set — only the change id is
            required: repositories can be added now or after the work starts, and the plan can
            be empty. */}
        <button
          ref={createRef}
          className="primary"
          disabled={!creatable}
          title={createBlocked ? "this workspace is unavailable" : undefined}
          onClick={create}
        >
          {busy ? "Creating…" : "Create idea"}
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
        <button ref={discardRef} onClick={onDiscard}>
          Discard
        </button>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <div className="wizard-body">
        <div className="wizard-plan" ref={planFrame}>
          <MarkdownEditor
            fill
            keyboardRef={planKeyboard}
            initialFocus={initialFocus}
            value={plan}
            onChange={editPlan}
            placeholder="What this change is, and how it might work. Stored as PLAN.md, for you and the agent to shape."
          />
        </div>

        <div className="wizard-sections" ref={sectionsRef}>
          {!steps && <span className="hint">loading…</span>}
          {issueSteps.map((info) => (
            <StepField key={info.id} info={info} ctx={ctx} pick={picks[info.extension]} source={source} />
          ))}

          <div className="form">
            <label>
              Workspace
              <select
                value={chosen ?? ""}
                disabled={Boolean(workspace)}
                onChange={(e) => onChange({ picked: e.target.value })}
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <small>
                {workspace
                  ? "the context the switcher is on — change it there"
                  : "which context this change belongs to"}
              </small>
            </label>
            <label>
              Project
              <select
                aria-label="new change project"
                value={project ?? ""}
                onChange={(e) =>
                  onChange({
                    project:
                      e.target.value === "" || chosen === undefined
                        ? undefined
                        : { workspace: chosen, id: e.target.value },
                  })
                }
              >
                <option value="">No project</option>
                {/* A project that is gone or archived since stays named: creating says why it cannot be. */}
                {project !== undefined && !openProjects.some((one) => one.id === project) && (
                  <option value={project}>
                    {projects?.find((one) => one.id === project)?.title ?? project}
                  </option>
                )}
                {openProjects.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.title}
                  </option>
                ))}
              </select>
              <small>The change is listed with it, and its agents are told where its files are.</small>
            </label>
            <label>
              Title
              <input value={title} readOnly placeholder="named by the plan's first # heading" />
              <small>Named by the plan&apos;s first # heading.</small>
            </label>
            <label>
              Change id
              <input value={id} onChange={(e) => editId(e.target.value)} placeholder="e.g. PROJ-123" />
              <small>Used as the directory name under the changes root.</small>
            </label>
            <label>
              Branch name
              <input
                value={branch}
                onChange={(e) => editBranch(e.target.value)}
                placeholder={id || "defaults to the change id"}
              />
            </label>
            <label>
              HarnessProfile
              <select
                aria-label="new change harness"
                value={draft.userHarnessProfile ?? ""}
                onChange={(e) =>
                  onChange({
                    userHarnessProfile: e.target.value === "" ? undefined : e.target.value,
                  })
                }
              >
                <option value="">Default (settings default)</option>
                {harnesses.map((entry) => (
                  <option key={entry.key} value={entry.key} disabled={entry.problem !== undefined}>
                    {entry.label}
                    {entry.problem === undefined ? "" : ` — ${entry.problem}`}
                  </option>
                ))}
              </select>
              <small>
                The harness this change&apos;s shell panes start. A repository harness is offered when its
                file is committed (tracked) in the repository, so a fresh worktree carries it too.
              </small>
            </label>
            <label>
              Subagent harness
              <select
                aria-label="new change subagent harness"
                value={draft.subagentHarnessProfile ?? ""}
                onChange={(e) =>
                  onChange({
                    subagentHarnessProfile: e.target.value === "" ? undefined : e.target.value,
                  })
                }
              >
                <option value="">Default (settings default)</option>
                {harnesses.map((entry) => (
                  <option key={entry.key} value={entry.key} disabled={entry.problem !== undefined}>
                    {entry.label}
                    {entry.problem === undefined ? "" : ` — ${entry.problem}`}
                  </option>
                ))}
              </select>
              <small>What a new subagent starts when its profile names no harness profile.</small>
            </label>
            <label>
              Workflow
              <select
                aria-label="new change workflow"
                value={workflowChoice}
                onChange={(e) => onChange({ workflow: e.target.value })}
              >
                <option value="">None</option>
                {workflows.list.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.label}
                    {isFallback(entry) ? " (default)" : ""}
                  </option>
                ))}
              </select>
              <small>
                The steps the agent follows — copied into the change, where you can change them on its
                Workflow tab.
              </small>
            </label>
            <div className="wizard-start-agent">
              <label className="wizard-check">
                <input
                  type="checkbox"
                  aria-label="start an agent on the workflow"
                  checked={startAgent}
                  disabled={workflowChoice === ""}
                  onChange={(e) => onChange({ startAgent: e.target.checked })}
                />
                <span>Start an agent on the workflow</span>
              </label>
              <small>
                {workflowChoice === ""
                  ? "Choose a workflow for an agent to follow."
                  : "Once the change is made, an agent opens in its terminal on the workflow's first step."}
              </small>
            </div>
          </div>

          <ReposField
            workspace={wireWorkspace}
            client={client}
            branchLabel={branch || id || "the change's branch"}
            repos={repos}
            onAdd={addRepo}
            onRemove={removeRepo}
            onChange={changeRepo}
          />

          {repoSteps.map((info) => (
            <StepField key={info.id} info={info} ctx={ctx} pick={picks[info.extension]} source={source} />
          ))}
        </div>
      </div>
    </div>
  );
}
