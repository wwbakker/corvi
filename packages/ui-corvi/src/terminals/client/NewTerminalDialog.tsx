/** The new-terminal dialog: shell or harness, in a chosen directory, or a web page as a browser tab,
 * opened by the "+" tab or the leader's positional key. 1/Enter starts a shell; 2 starts a harness;
 * 3 picks a web page and its address; the dialog owns its keys while it is open. A harness can also resume one of the sessions an agent ran in the change,
 * picked from the list below the form: it opens where the session ran, with a profile of its own
 * program. A session that is already open in a window is switched to instead of opened twice. */
import { type JSX, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** What opened the dialog. The leader key is advertised by the keycaps, so the dialog shows the
 * keys it answers to; the "+" tab is a control you already pressed, and a key hint there is a
 * second set of instructions for a choice the pointer is making. */
export type NewTerminalOpener = "keyboard" | "pointer";
import { ChangeId } from "@corvi/contracts/changes";
import type { Change } from "../../app-root/api.ts";
import type { TerminalWindow } from "../../domain/terminal.ts";
import type { CorviClient } from "@corvi/client";
import type { RunnerChoicesDto } from "@corvi/contracts/runners";
import type { HarnessSessionDto } from "@corvi/contracts/transcripts";
import { completeBrowserUrl, type BrowserTabDto } from "@corvi/contracts/browser";
import { ago } from "../../domain/time.ts";
import {
  openMark,
  openSessionIn,
  profileForSession,
  sessionTitle,
  type OpenSession,
} from "./resumeSession.ts";
import { getPref, setPref } from "../../app-root/prefs.ts";
import { offMark, offeredHarnessProfiles } from "../../harnesses/offered.ts";
import { isOpenHere } from "../../machines/here.ts";
import { environmentOptions, poolOptions, runnerOfOptions, type RunnerOption } from "../runner.ts";

type Kind = "shell" | "harness" | "web";

/** The choices in the order the arrows walk them and the digits number them. */
const KINDS: readonly Kind[] = ["shell", "harness", "web"];

const kindOf = (stored: string | null | undefined): Kind =>
  stored === "harness" || stored === "web" ? stored : "shell";

const LAST_KIND = "corvi:new-terminal-kind";
const LAST_DIR = "corvi:new-terminal-dir";
const LAST_HARNESS = "corvi:new-terminal-harness";
const LAST_URL = "corvi:new-terminal-url";

/** One of the choices of where the terminal runs; nothing where there is nothing to choose. */
function RunnerSelect({
  title,
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  readonly title: string;
  readonly label: string;
  readonly options: readonly RunnerOption[];
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}): JSX.Element | null {
  if (options.length === 0) return null;
  return (
    <label>
      <span>{title}</span>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.unavailable !== undefined}>
            {option.label}
            {option.unavailable === undefined ? "" : ` — ${option.unavailable}`}
          </option>
        ))}
      </select>
    </label>
  );
}

export function NewTerminalDialog({
  open,
  opener,
  change,
  client,
  windows,
  currentDirectory,
  onClose,
  onCreated,
  onBrowserOpened,
}: {
  open: boolean;
  /** How it was opened: with the keys showing, or with the pointer. */
  opener: NewTerminalOpener;
  change: Change;
  client: CorviClient;
  /** The change's windows as they are now: which sessions are already open in one. */
  windows: readonly TerminalWindow[];
  /** Where the active pane's shell is now, the dialog's default directory. */
  currentDirectory?: string;
  onClose: () => void;
  /** The change's windows after the create, or after the switch to a window that has the picked
   * session open, which is what the page applies to its window list. Both paths answer with the list: a window action's answer is the list, and a harness window's
   * carries it beside the new pane's id. */
  onCreated: (windows: readonly TerminalWindow[]) => void | Promise<void>;
  /** A web page was opened as a browser tab: the tab, and the change's tabs with it. */
  onBrowserOpened: (tab: BrowserTabDto, tabs: readonly BrowserTabDto[]) => void | Promise<void>;
}): JSX.Element {
  // The chips are the leader's promise kept: they are in the dialog because a modal one lives in
  // the browser's top layer, where the leader's own overlay cannot be drawn.
  const keysShown = opener === "keyboard";
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<Kind>(() => kindOf(getPref(LAST_KIND)));
  const [address, setAddress] = useState(() => getPref(LAST_URL) ?? "");
  const addressRef = useRef<HTMLInputElement>(null);
  const [directory, setDirectory] = useState(() => getPref(LAST_DIR) ?? "current");
  const [harness, setHarness] = useState(() => getPref(LAST_HARNESS) ?? "");
  const [directories, setDirectories] = useState<readonly { path: string; label: string }[]>([]);
  const [harnesses, setHarnesses] = useState<
    readonly { key: string; label: string; harness?: string; problem?: string }[]
  >([]);
  /** The sessions it can resume: undefined while they are looked for, null when they could not be. */
  const [sessions, setSessions] = useState<readonly HarnessSessionDto[] | null | undefined>(undefined);
  /** The session the harness resumes; null starts a new one. */
  const [resume, setResume] = useState<HarnessSessionDto | null>(null);
  /** The change's user harness profile, once the list says it: what "Change default" starts. */
  const [userDefault, setUserDefault] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Where the window can be asked to run, once the server says; and what was picked, which is not
   * remembered: a window somewhere else than the change says is this window's own exception. */
  const [choices, setChoices] = useState<RunnerChoicesDto>();
  const [pool, setPool] = useState("");
  const [environment, setEnvironment] = useState("");

  useEffect(() => {
    if (!open) return;
    const asking = new AbortController();
    setPool("");
    setEnvironment("");
    client.terminals
      .runnerChoices(ChangeId.make(change.id), { signal: asking.signal })
      .then((choices) => !asking.signal.aborted && setChoices(choices))
      // Without the choices a window still opens, where the change says.
      .catch(() => !asking.signal.aborted && setChoices(undefined));
    return () => asking.abort();
  }, [open, change.id, client]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
    // Opened on a web page (the last choice), the address is what to type next.
    if (open && kind === "web") addressRef.current?.focus();
    // Only an opening moves the focus; a choice made inside the dialog does its own.
  }, [open]);

  // Sessions are looked for on their own: reading the harnesses' stores can take a while, and the
  // dialog is usable before they arrive. Every opening starts on a new session.
  useEffect(() => {
    if (!open) return;
    // Closing the dialog stops the look: a slow store (opencode's CLI) is not waited for.
    const looking = new AbortController();
    setResume(null);
    setSessions(undefined);
    client.harnessProfiles
      .sessions(ChangeId.make(change.id), { signal: looking.signal })
      .then((found) => !looking.signal.aborted && setSessions(found))
      .catch(() => !looking.signal.aborted && setSessions(null));
    return () => looking.abort();
  }, [open, change.id, client]);

  useEffect(() => {
    if (!open) return;
    const changeId = ChangeId.make(change.id);
    // Restore only after both lists are in hand: a stored checkout is valid only if the checkout
    // list knows it, and a stored "Change default" (empty key) is a real remembered choice.
    Promise.all([
      client.changes.checkouts(changeId).catch(() => []),
      client.harnessProfiles.summaries(changeId).catch((error: Error) => {
        setError(error.message);
        return null;
      }),
    ]).then(([repos, listed]) => {
      setDirectories(repos.map((repo) => ({ path: repo.checkoutLocation, label: repo.checkoutLocation })));
      if (listed === null) return;
      // The change's own choice (or the default it falls back on) is kept even when it is turned
      // off: it is what a window starts with. A remembered pick that is off now is not offered.
      const fallback = listed.selection.userHarnessProfile ?? listed.selection.userDefault;
      const offered = offeredHarnessProfiles(listed.harnessProfiles, fallback);
      setHarnesses(
        offered.map((one) => ({
          key: one.key,
          label: `${one.label} (${one.harness ?? "?"})${offMark(one)}`,
          ...(one.harness === undefined ? {} : { harness: one.harness }),
          ...(one.problem === undefined ? {} : { problem: one.problem }),
        })),
      );
      setUserDefault(listed.selection.userHarnessProfile ?? listed.selection.userDefault);
      const storedDirectory = getPref(LAST_DIR);
      if (
        storedDirectory !== undefined &&
        storedDirectory !== "current" &&
        storedDirectory !== "change" &&
        !repos.some((repo) => repo.checkoutLocation === storedDirectory)
      ) {
        setDirectory("current");
      }
      const storedHarness = getPref(LAST_HARNESS);
      if (
        storedHarness === undefined ||
        (storedHarness !== "" && !offered.some((one) => one.key === storedHarness))
      ) {
        setHarness(fallback);
      }
    });
  }, [open, change.id, client]);

  /** The harness a key runs ("" is the change default), when it can run at all. */
  const harnessOf = (key: string): string | undefined => {
    const entry = harnesses.find((one) => one.key === (key === "" ? userDefault : key));
    return entry?.problem === undefined ? entry?.harness : undefined;
  };
  /** Where the picked session is already open: it is switched to, and needs no profile. */
  const resumeOpen = resume === null ? undefined : openSessionIn(resume, windows);
  const switching = resumeOpen !== undefined;
  /** Whether the chosen profile can resume the picked session (always, when none is picked). */
  const resumable = resume === null || harnessOf(harness) === resume.harness;

  // A shell or a page resumes nothing: switching to one lets go of the picked session.
  useEffect(() => {
    if (kind === "harness" || resume === null) return;
    setResume(null);
    // A session's own error (no profile runs it) goes with it.
    setError(null);
  }, [kind, resume]);

  // The profiles can arrive after a session was picked, or replace the choice made for it: the
  // pick then gets a profile of its harness again. So does one whose window closed meanwhile.
  useEffect(() => {
    if (resume !== null && switching) {
      // Switching needs no profile: an error about a missing one no longer holds.
      setError(null);
      return;
    }
    if (resume === null || harnesses.length === 0 || harnessOf(harness) === resume.harness) return;
    const key = profileForSession({
      harness: resume.harness,
      selected: harness,
      userDefault,
      profiles: harnesses,
    });
    if (key === undefined) setError(`no harness profile runs ${resume.harness}`);
    else {
      setError(null);
      setHarness(key);
    }
    // Only a change of what was picked or offered re-picks; `harness` changing is the user's own.
  }, [resume, switching, harnesses, userDefault]);

  /** Pick a session to resume (or none): the harness is the session's, and the profile one that
   * runs it — the user's choice when it does. One that is open in a window needs no profile. */
  const pick = (session: HarnessSessionDto | null): string | undefined => {
    setError(null);
    setResume(session);
    if (session === null) return harness;
    setKind("harness");
    if (openSessionIn(session, windows) !== undefined) return harness;
    const key = profileForSession({
      harness: session.harness,
      selected: harness,
      userDefault,
      profiles: harnesses,
    });
    if (key === undefined) setError(`no harness profile runs ${session.harness}`);
    else setHarness(key);
    return key;
  };

  /** Show the window that has the picked session open, in front and on the session's pane. */
  const switchTo = async (open: OpenSession): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const after = await client.terminals.windowAction(ChangeId.make(change.id), {
        action: "focus-pane",
        window: open.window.id,
        pane: open.pane,
      });
      // A pane that closed meanwhile is no failure to the server: its answer just does not have it.
      if (!after.some((window) => window.id === open.window.id && window.panes.includes(open.pane))) {
        setError("the session's window has closed");
        return;
      }
      await onCreated(after);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Pick a row of the session list and start it at once: a harness, new or resumed. */
  const startRow = (session: HarnessSessionDto | null): void => {
    const key = pick(session);
    if (key !== undefined) void start("harness", { resume: session, harness: key });
  };

  /** Start what the dialog shows, or — for a double-click, which picks and starts at once, before
   * the pick is in the state — what was just picked. */
  const start = async (
    wanted: Kind,
    picked?: { readonly resume: HarnessSessionDto | null; readonly harness: string },
  ): Promise<void> => {
    if (busy) return;
    if (wanted === "web") {
      await openPage();
      return;
    }
    const resuming = wanted === "harness" ? (picked === undefined ? resume : picked.resume) : null;
    const open = resuming === null ? undefined : openSessionIn(resuming, windows);
    if (open !== undefined) {
      await switchTo(open);
      return;
    }
    const chosen = picked?.harness ?? harness;
    // "Change default" names nothing until the change's list says what it is.
    if (wanted === "harness" && chosen === "" && userDefault === "") return;
    if (resuming !== null && harnessOf(chosen) !== resuming.harness) {
      setError(`no harness profile runs ${resuming.harness}`);
      return;
    }
    setBusy(true);
    setError(null);
    setPref(LAST_KIND, wanted);
    // A resumed session's directory and profile are the session's, not a choice to remember.
    if (resuming === null) {
      setPref(LAST_DIR, directory);
      // "Change default" is a choice worth remembering too.
      setPref(LAST_HARNESS, chosen);
    }
    try {
      // The selector's three values are distinct: the current pane's directory, the change root
      // (the server's sentinel), or one checkout's absolute path. Always sent explicitly, so the
      // same label cannot mean two things for a shell and a harness.
      const target = directory === "current" ? "current" : directory === "" ? "change" : directory;
      // A resumed session runs where it ran: its state is there.
      const runner = resuming === null ? runnerOfOptions(pool, environment) : undefined;
      const created =
        wanted === "shell"
          ? await client.terminals.windowAction(ChangeId.make(change.id), {
              action: "new",
              directory: target,
              ...(runner === undefined ? {} : { runner }),
            })
          : (
              await client.harnessProfiles.openWindow(
                ChangeId.make(change.id),
                resuming === null
                  ? {
                      harnessProfile: chosen === "" ? userDefault : chosen,
                      directory: target,
                      ...(runner === undefined ? {} : { runner }),
                    }
                  : {
                      harnessProfile: chosen === "" ? userDefault : chosen,
                      directory: resuming.cwd,
                      resume: { harness: resuming.harness, sessionId: resuming.sessionId },
                    },
              )
            ).windows;
      // The answer is handed over before the dialog closes: the page applies it, so the view it
      // moves to already knows about the window it is showing.
      await onCreated(created);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Open the typed address as a browser tab of the change. */
  const openPage = async (): Promise<void> => {
    const completed = completeBrowserUrl(address);
    if (!completed.ok) {
      setError(completed.reason);
      addressRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setPref(LAST_KIND, "web");
    setPref(LAST_URL, completed.url);
    try {
      const opened = await client.browser.open(ChangeId.make(change.id), completed.url);
      await onBrowserOpened(opened.tab, opened.tabs);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Pick a choice; the web page's address takes the keyboard, since typing it is what comes next. */
  const choose = (next: Kind): void => {
    setKind(next);
    if (next === "web") requestAnimationFrame(() => addressRef.current?.focus());
  };

  return (
    <dialog
      ref={dialog}
      className="new-terminal-dialog"
      aria-label="new terminal"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        // The dialog owns its keys. A select still takes its own arrows; typing a digit or Enter
        // elsewhere is the dialog's choice.
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
          return;
        }
        if (event.target instanceof HTMLSelectElement) return;
        // The address field takes its own keys; Enter in it opens the page.
        if (event.target instanceof HTMLInputElement) {
          if (event.key === "Enter") {
            event.preventDefault();
            void start(kind);
          }
          return;
        }
        const row =
          event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-row]") : null;
        if (row !== null) {
          // In the session list the arrows move the pick from the focused row, and Enter starts it.
          const rows = [null, ...(sessions ?? [])];
          const at = Number(row.dataset.row);
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = Math.max(0, Math.min(rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
            // Rendered at once, so focus is on the new row before the next key arrives.
            flushSync(() => pick(rows[next] ?? null));
            row.parentElement?.querySelector<HTMLElement>(`[data-row="${next}"]`)?.focus();
            return;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            startRow(rows[at] ?? null);
            return;
          }
        }
        if (event.key === "1") {
          event.preventDefault();
          void start("shell");
        } else if (event.key === "2") {
          event.preventDefault();
          void start("harness");
        } else if (event.key === "3") {
          // A page needs its address first: the digit picks it and hands the field the keyboard.
          event.preventDefault();
          choose("web");
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : KINDS.length - 1;
          const next = KINDS[(KINDS.indexOf(kind) + step) % KINDS.length] ?? "shell";
          choose(next);
        } else if (event.key === "Enter") {
          event.preventDefault();
          void start(kind);
        }
      }}
    >
      <header>
        <h2>New terminal</h2>
        <span className="spacer" />
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </header>
      <div className="terminal-choices" role="radiogroup" aria-label="what to open">
        <button
          type="button"
          role="radio"
          aria-checked={kind === "shell"}
          className={kind === "shell" ? "choice current" : "choice"}
          onClick={() => choose("shell")}
          onDoubleClick={() => void start("shell")}
        >
          {keysShown && <kbd>1</kbd>}
          <strong>Shell</strong>
          <span className="hint">a shell with the change&apos;s user harness profile</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={kind === "harness"}
          className={kind === "harness" ? "choice current" : "choice"}
          onClick={() => choose("harness")}
          onDoubleClick={() => void start("harness")}
        >
          {keysShown && <kbd>2</kbd>}
          <strong>Harness profile</strong>
          <span className="hint">
            start the program with a harness profile, in a new window named after it
          </span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={kind === "web"}
          className={kind === "web" ? "choice current" : "choice"}
          onClick={() => choose("web")}
        >
          {keysShown && <kbd>3</kbd>}
          <strong>Web page</strong>
          <span className="hint">a page shown as a tab of the change, such as its dev server</span>
        </button>
      </div>
      {kind === "web" ? (
        <div className="form">
          <label>
            <span>Address</span>
            <input
              ref={addressRef}
              aria-label="web page address"
              placeholder="localhost:3000"
              spellCheck={false}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </label>
        </div>
      ) : (
        <>
          <div className="form">
            <label>
              <span>Directory</span>
              <select
                aria-label="terminal directory"
                value={kind === "harness" && resume !== null ? "resume" : directory}
                disabled={kind === "harness" && resume !== null}
                onChange={(event) => setDirectory(event.target.value)}
              >
                {kind === "harness" && resume !== null && (
                  <option value="resume">Where the session ran ({resume.cwd})</option>
                )}
                <option value="current">
                  Current pane{currentDirectory === undefined ? "" : ` (${currentDirectory})`}
                </option>
                <option value="change">Change root</option>
                {directories.map((entry) => (
                  <option key={entry.path} value={entry.path}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
            {choices !== undefined && (
              <>
                <RunnerSelect
                  title="Runs on"
                  label="machine the terminal runs on"
                  options={poolOptions(choices, isOpenHere())}
                  value={kind === "harness" && resume !== null ? "" : pool}
                  disabled={kind === "harness" && resume !== null}
                  onChange={(next) => {
                    setPool(next);
                    // The other machine may run no containers.
                    setEnvironment("");
                  }}
                />
                <RunnerSelect
                  title="Directly or in a container"
                  label="directly or in a container"
                  options={environmentOptions(choices, pool)}
                  value={kind === "harness" && resume !== null ? "" : environment}
                  disabled={kind === "harness" && resume !== null}
                  onChange={setEnvironment}
                />
              </>
            )}
            <label>
              <span>Harness profile</span>
              <select
                aria-label="terminal harness profile"
                value={harness}
                disabled={kind !== "harness" || switching}
                onChange={(event) => setHarness(event.target.value)}
              >
                <option value="" disabled={resume !== null && harnessOf("") !== resume.harness}>
                  {userDefault === "" ? "Change default" : `Change default (${userDefault})`}
                </option>
                {harnesses.map((entry) => (
                  <option
                    key={entry.key}
                    value={entry.key}
                    disabled={
                      entry.problem !== undefined || (resume !== null && entry.harness !== resume.harness)
                    }
                  >
                    {entry.label}
                    {entry.problem === undefined ? "" : ` — ${entry.problem}`}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="session-section">
            <span className="session-heading">Resume a session</span>
            <div className="session-list" role="listbox" aria-label="sessions to resume">
              <button
                type="button"
                role="option"
                aria-selected={resume === null}
                data-row={0}
                tabIndex={resume === null ? 0 : -1}
                className={resume === null ? "session current" : "session"}
                onClick={() => pick(null)}
                onDoubleClick={() => startRow(null)}
              >
                <strong>New session</strong>
              </button>
              {(sessions ?? []).map((session, index) => {
                const open = openSessionIn(session, windows);
                const picked = resume?.sessionId === session.sessionId && resume.harness === session.harness;
                return (
                  <button
                    key={`${session.harness}:${session.sessionId}`}
                    type="button"
                    role="option"
                    aria-selected={picked}
                    data-row={index + 1}
                    tabIndex={picked ? 0 : -1}
                    className={picked ? "session current" : "session"}
                    title={`${session.cwd}\nlast changed ${new Date(session.updatedAt).toLocaleString()}`}
                    onClick={() => pick(session)}
                    onDoubleClick={() => startRow(session)}
                  >
                    <strong>{sessionTitle(session)}</strong>
                    <span className="hint">
                      {session.harness}
                      {session.where === "" ? "" : ` · ${session.where}`}
                      {open !== undefined && (
                        <>
                          {" · "}
                          <span className="open-mark">{openMark(session, open)}</span>
                        </>
                      )}
                    </span>
                    <span className="when">{ago(session.updatedAt)}</span>
                  </button>
                );
              })}
              {sessions === undefined && <span className="hint session-note">Looking for sessions…</span>}
              {sessions === null && <span className="hint session-note">Sessions could not be read.</span>}
              {sessions !== undefined && sessions !== null && sessions.length === 0 && (
                <span className="hint session-note">No sessions in this change yet.</span>
              )}
            </div>
          </div>
        </>
      )}
      {error !== null && <div className="error-banner">{error}</div>}
      <footer>
        {keysShown && (
          <span className="hint">
            <kbd>1</kbd> shell · <kbd>2</kbd> harness · <kbd>3</kbd> web page · <kbd>Enter</kbd> open ·{" "}
            <kbd>Esc</kbd> close
          </span>
        )}
        <span className="spacer" />
        <button
          type="button"
          className="create"
          disabled={
            busy ||
            (kind === "harness" && !resumable && !switching) ||
            (kind === "harness" && harness === "" && userDefault === "" && !switching)
          }
          onClick={() => void start(kind)}
        >
          {busy
            ? switching
              ? "Switching…"
              : "Opening…"
            : kind === "web"
              ? "Open page"
              : kind === "shell"
                ? "Open shell"
                : switching
                  ? "Switch to window"
                  : resume !== null
                    ? "Resume session"
                    : "Start harness"}
        </button>
      </footer>
    </dialog>
  );
}
