import { test, expect } from "bun:test";
import {
  hostNotice,
  isViewing,
  noticeOf,
  noticeText,
  shouldNotify,
  type Notice,
  type OnScreen,
} from "../src/app-root/notify.tsx";
import { whoseOf, whoseOfKey, windowsKey } from "../src/app-root/whose.ts";
import type { TerminalWindow } from "../src/domain/terminal.ts";

/**
 * The page's half of the notification decision. The rule is deliberately "everything except
 * looking straight at it": the strict reading — never notify for the tab you are on — would stay
 * silent exactly when a notification helps, with the app behind another window.
 */
test("only looking straight at the window that wants you is silent", () => {
  expect(shouldNotify({ viewing: true, visible: true, focused: true })).toBe(false);
  // Backgrounded: notify, even with the right tab open.
  expect(shouldNotify({ viewing: true, visible: true, focused: false })).toBe(true);
  expect(shouldNotify({ viewing: true, visible: false, focused: true })).toBe(true);
  // Another change, or another page of this one.
  expect(shouldNotify({ viewing: false, visible: true, focused: true })).toBe(true);
});

test("the notice reads as the session's name and what it just said", () => {
  const base = { change: "PROJ-1681", window: "@7", label: "Build PROJ-1681", sound: true };
  expect(noticeText(base)).toEqual({ title: "Build PROJ-1681", body: "waiting for you" });
  expect(noticeText({ ...base, note: "I fixed the layout." })).toEqual({
    title: "Build PROJ-1681",
    body: "I fixed the layout.",
  });
  // A presenter that said nothing falls back to the plain sentence.
  expect(noticeText({ ...base, note: "   " }).body).toBe("waiting for you");
});

test("a notice says whether the agent needs your input or is done", () => {
  const base = { change: "PROJ-1681", window: "@7", label: "Build PROJ-1681", sound: true };
  expect(noticeText({ ...base, reason: "input" }).body).toBe("needs your input");
  expect(
    noticeText({ ...base, reason: "input", note: "Claude needs your permission to use Bash" }).body,
  ).toBe("Needs your input: Claude needs your permission to use Bash");
  expect(noticeText({ ...base, reason: "done" }).body).toBe("done");
  expect(noticeText({ ...base, reason: "done", note: "All green." }).body).toBe("All green.");
  // The host hears why, to pick the sound; a notice that did not say carries nothing.
  expect(hostNotice({ ...base, reason: "done" }, noticeText(base)).reason).toBe("done");
  expect(hostNotice(base, noticeText(base))).not.toHaveProperty("reason");
});

const WINDOW = {
  index: 0,
  id: "w-1",
  label: "Build",
  detail: "",
  attention: true,
  active: true,
  activity: false,
  panes: [],
  activePane: "s-1",
} as const satisfies TerminalWindow;

const NOTICE = { change: "PROJ-1681", window: "w-1", label: "Build", sound: true } as const satisfies Notice;

/** Looking at the change of `NOTICE`, at its window. */
const LOOKING: OnScreen = {
  source: "",
  whose: { role: "change", change: NOTICE.change },
  terminalShown: true,
  windows: [WINDOW],
  orchestratorShown: false,
};

test("a change's identity for suppression is its source as well as its id", () => {
  const onScreen: OnScreen = { ...LOOKING, source: "remote-client" };
  const remote: Notice = { ...NOTICE, source: "remote-client" };
  // Looking straight at the remote change's window: silent.
  expect(isViewing(onScreen, remote)).toBe(true);
  // A local change sharing the id is a different change: looking at it is NOT looking at the
  // remote one, so the remote notice is not wrongly suppressed.
  expect(isViewing({ ...onScreen, source: "" }, remote)).toBe(false);
  // And the local notice is suppressed only by the local change, not by the remote one.
  const local: Notice = { ...NOTICE, source: "" };
  expect(isViewing({ ...onScreen, source: "" }, local)).toBe(true);
  expect(isViewing(onScreen, local)).toBe(false);
});

test("a project's notice is about its windows as a change's is, and a click opens them", () => {
  const { change: _, ...rest } = NOTICE;
  const notes = { workspace: "work", project: "notes" };
  const notice: Notice = { ...rest, ...notes, source: "" };
  const onScreen: OnScreen = { ...LOOKING, whose: { role: "project", ...notes } };
  expect(isViewing(onScreen, notice)).toBe(true);
  expect(isViewing({ ...onScreen, whose: { role: "project", ...notes, project: "other" } }, notice)).toBe(
    false,
  );
  expect(isViewing({ ...onScreen, whose: undefined }, notice)).toBe(false);
  const shown = hostNotice(notice, noticeText(notice));
  expect(shown).toMatchObject({ window: "w-1", subtitle: "notes" });
  // What the desktop gives back on a click says whose it was.
  expect(whoseOfKey(shown.change)).toEqual({ role: "project", ...notes });
  const other = hostNotice({ ...notice, project: "other" }, noticeText(notice));
  expect(other.id).not.toBe(shown.id);
});

test("an orchestrator's notice is quiet on its own view only, not beside the project's terminals", () => {
  const { change: _, ...rest } = NOTICE;
  const notes = { workspace: "work", project: "notes" };
  const notice: Notice = { ...rest, ...notes, source: "", orchestrator: true };
  const onScreen: OnScreen = { ...LOOKING, whose: { role: "project", ...notes } };
  expect(isViewing(onScreen, notice)).toBe(false);
  expect(isViewing({ ...onScreen, orchestratorShown: true }, notice)).toBe(true);
  expect(isViewing({ ...onScreen, orchestratorShown: true, source: "far" }, notice)).toBe(false);
  expect(whoseOfKey(hostNotice(notice, noticeText(notice)).change)).toEqual({
    role: "orchestrator",
    ...notes,
  });
});

test("whose windows something is about reads back from its key, and is nobody's without one", () => {
  for (const whose of [
    { role: "change", change: "PROJ-1" },
    { role: "project", workspace: "work", project: "notes" },
    { role: "orchestrator", workspace: "work", project: "notes" },
  ] as const)
    expect(whoseOfKey(windowsKey(whose))).toEqual(whose);
  expect(whoseOfKey("")).toBeUndefined();
  expect(whoseOf({ workspace: "work" })).toBeUndefined();
});

test("a run that closed its window is told even when it was on screen, and opens only its change", () => {
  const closed: Notice = { ...NOTICE, source: "", closed: true };
  const onScreen = LOOKING;
  expect(isViewing(onScreen, { ...closed, closed: false })).toBe(true);
  expect(isViewing(onScreen, closed)).toBe(false);
  const text = { title: "Set up", body: "finished with exit code 0" };
  expect(hostNotice(closed, text).window).toBe("");
  expect(hostNotice(closed, text).change).toBe(NOTICE.change);
  expect(hostNotice({ ...closed, closed: false }, text).window).toBe(NOTICE.window);
});

test("a local notify and a remote source envelope both read as a notice", () => {
  expect(noticeOf("notify", JSON.stringify(NOTICE))).toEqual({ notice: NOTICE, source: "" });
  const envelope = { source: "remote-client", event: "notify", data: JSON.stringify(NOTICE) };
  expect(noticeOf("source", JSON.stringify(envelope))).toEqual({
    notice: NOTICE,
    source: "remote-client",
  });
  // Another event in the envelope, and anything unreadable, is no notice.
  expect(noticeOf("source", JSON.stringify({ source: "x", event: "changes", data: "" }))).toBeUndefined();
  expect(noticeOf("notify", "not json")).toBeUndefined();
  expect(noticeOf("source", "{")).toBeUndefined();
});

test("the host payload carries the source, and names it in the banner", () => {
  const local = hostNotice({ ...NOTICE, source: "" }, noticeText(NOTICE));
  expect(local.source).toBe("");
  expect(local.change).toBe(NOTICE.change);
  expect(local.window).toBe(NOTICE.window);
  // A local notice's banner says only the change.
  expect(local.subtitle).toBe(NOTICE.change);

  const remote = hostNotice({ ...NOTICE, source: "remote-client" }, noticeText(NOTICE));
  expect(remote.source).toBe("remote-client");
  // The banner names the server, the way the toast does, so two servers with the same id differ.
  expect(remote.subtitle).toBe(`remote-client · ${NOTICE.change}`);
  // A local and a remote notice for the same change id and window are different banners.
  expect(remote.id).not.toBe(local.id);
});

test("hyphens in ids do not collide two notices' banner keys", () => {
  const key = (notice: Notice): string => hostNotice(notice, noticeText(notice)).id;
  // ("a", "b-c") and ("a-b", "c") are different notices; a "-" separator would give both
  // "a-b-c-w" and let one replace the other's banner.
  const first = { ...NOTICE, source: "a", change: "b-c", window: "w" };
  const second = { ...NOTICE, source: "a-b", change: "c", window: "w" };
  expect(key(first)).not.toBe(key(second));
  // The same notice repeats its own key: a repeat replaces its banner rather than stacking one.
  expect(key(first)).toBe(key({ ...first }));
});

test("an event that is not about a window is its own sentence, with a place only when it has one", () => {
  const created: Notice = { kind: "change.created", level: "silent", label: "A was created", sound: false };
  expect(noticeText(created)).toEqual({ title: "A was created", body: "" });
  expect(hostNotice(created, noticeText(created))).toMatchObject({ subtitle: "", change: "", window: "" });
  const remote: Notice = { ...created, change: "A", source: "remote-client", note: "why" };
  expect(noticeText(remote).body).toBe("why");
  expect(hostNotice(remote, noticeText(remote)).subtitle).toBe("remote-client · A");
  // Two kinds of one change do not replace each other's banner; the same kind does.
  const key = (notice: Notice): string => hostNotice(notice, noticeText(notice)).id;
  expect(key({ ...created, kind: "change.completed" })).not.toBe(key(created));
  expect(key({ ...created, label: "again" })).toBe(key(created));
  // A window's own kinds keep the words they had.
  expect(noticeText({ ...NOTICE, kind: "agent.done", reason: "done" }).body).toBe("done");
});
