/** What the change page and the dashboard show around completing and cancelling a change: the
 * dialogs that ask before forcing, the refusals that open them, the completion card's notes, and
 * the change's action menu. What the server decides (readiness, the steps, the refusals' bodies)
 * is pinned in `apps/server/test/complete.test.ts` and `ideation.test.ts`. */
import { expect, test } from "bun:test";
import type { Change } from "@corvi/changes/record";
import { changeActions } from "../src/change-page/client/changeActions.ts";

test("CompleteAnywayDialog: every reason needs its own acknowledge", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CompleteAnywayDialog, canCompleteAnyway } =
    await import("../src/change-page/client/CompleteAnywayDialog.tsx");
  const refusal = {
    reasons: [
      { text: "orders: no pull request", kind: "forceable" as const },
      { text: "api: 2 unpushed commit(s)", kind: "forceable" as const },
    ],
    toMerge: [],
  };
  const html = renderToStaticMarkup(
    createElement(CompleteAnywayDialog, {
      changeId: "PROJ-x",
      refusal,
      busy: false,
      onComplete: () => {},
      onClose: () => {},
    }),
  );
  // Both reasons listed, each with its own checkbox.
  expect(html).toContain("orders: no pull request");
  expect(html).toContain("api: 2 unpushed commit(s)");
  expect(html.match(/type="checkbox"/g)?.length).toBe(2);
  expect(html).toContain("Complete anyway");
  // The gating itself: one acknowledge is not all, and a hard reason never is.
  expect(canCompleteAnyway(refusal.reasons, [false, false])).toBe(false);
  expect(canCompleteAnyway(refusal.reasons, [true, false])).toBe(false);
  expect(canCompleteAnyway(refusal.reasons, [true, true])).toBe(true);
  expect(canCompleteAnyway([{ text: "orders: uncommitted changes", kind: "hard" as const }], [true])).toBe(
    false,
  );
});
test("CompleteAnywayDialog: hard reasons offer no override button", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CompleteAnywayDialog } = await import("../src/change-page/client/CompleteAnywayDialog.tsx");
  const html = renderToStaticMarkup(
    createElement(CompleteAnywayDialog, {
      changeId: "PROJ-x",
      refusal: {
        reasons: [{ text: "orders: uncommitted changes", kind: "hard" as const }],
        toMerge: [],
      },
      busy: false,
      onComplete: () => {},
      onClose: () => {},
    }),
  );
  expect(html).toContain("cannot be overridden");
  expect(html).not.toContain("Complete anyway");
});
test("CompleteAnywayDialog: says which pull requests will still be merged", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CompleteAnywayDialog } = await import("../src/change-page/client/CompleteAnywayDialog.tsx");
  const html = renderToStaticMarkup(
    createElement(CompleteAnywayDialog, {
      changeId: "PROJ-x",
      refusal: {
        reasons: [{ text: "orders: no pull request", kind: "forceable" as const }],
        // Merges that are ready still happen, even though the change is forced: the dialog says
        // so rather than letting "not merged stay unmerged" read as every repository.
        toMerge: [{ repo: "/repos/orders", number: 7 }],
      },
      busy: false,
      onComplete: () => {},
      onClose: () => {},
    }),
  );
  expect(html).toContain("will still be merged");
  expect(html).toContain("#7 orders");
});
test("CancelDialog: the confirm waits for the acknowledge the server names", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CancelDialog } = await import("../src/change-page/client/CancelDialog.tsx");
  const render = (props: { reasons: string[]; acked: boolean }): string =>
    renderToStaticMarkup(
      createElement(CancelDialog, {
        changeId: "PROJ-x",
        reasons: props.reasons,
        acked: props.acked,
        busy: false,
        onAck: () => {},
        onConfirm: () => {},
        onClose: () => {},
      }),
    );
  // What goes, named and not acknowledged: the only disabled control is the confirm.
  const reasons = ["orders: untracked files: build/", "orders: commits that were never pushed"];
  const warned = render({ reasons, acked: false });
  expect(warned).toContain("<li>orders: untracked files: build/</li>");
  expect(warned).toContain("<li>orders: commits that were never pushed</li>");
  expect(warned.match(/disabled=""/g)?.length).toBe(1);
  // Acknowledged: nothing is disabled, so confirming can go ahead.
  expect(render({ reasons, acked: true })).not.toContain("disabled");
  // Nothing to warn about: the confirm is available without an acknowledge.
  expect(render({ reasons: [], acked: false })).not.toContain("disabled");
  // One wording for every change: cancelling is what it does, idea or not.
  expect(render({ reasons: [], acked: false })).toContain("Cancel change");
});
test("overrideNote: only a finished forced completion says it completed with overrides", async () => {
  const { overrideNote } = await import("../src/dashboard/client/CompletionCard.tsx");
  const step = { id: "check", label: "check", state: "done" as const };
  // Finished and forced: the note names what was overridden.
  expect(
    overrideNote({
      startedAt: "t",
      finishedAt: "t",
      forced: true,
      overridden: ["orders: no pull request"],
      steps: [step],
    }),
  ).toBe("Completed with overrides: orders: no pull request.");
  // Stopped: the check step's detail carries the reasons; "completed" would be false.
  expect(
    overrideNote({
      startedAt: "t",
      forced: true,
      overridden: ["orders: no pull request"],
      error: "cannot complete",
      steps: [step],
    }),
  ).toBeUndefined();
  // Not forced, or nothing overridden: no note at all.
  expect(overrideNote({ startedAt: "t", finishedAt: "t", overridden: ["x"], steps: [step] })).toBeUndefined();
  expect(overrideNote({ startedAt: "t", finishedAt: "t", forced: true, steps: [step] })).toBeUndefined();
});
test("isConflict: a plain 409 is the record moving, not a dialog", async () => {
  const { isConflict } = await import("../src/change-page/client/refusals.ts");
  expect(isConflict({ status: 409, body: {} })).toBe(true);
  expect(isConflict({ status: 400, body: {} })).toBe(false);
  expect(isConflict(undefined)).toBe(false);
  expect(isConflict("boom")).toBe(false);
});

test("completionRefusal/forceQuestion: only a structured 409 opens a dialog", async () => {
  const { completionRefusal, forceQuestion } = await import("../src/change-page/client/refusals.ts");
  const failure = (status: number, body: unknown): { status: number; body: unknown } => ({
    status,
    body,
  });
  expect(
    completionRefusal(
      failure(409, {
        reasons: [{ text: "orders: no pull request", kind: "forceable" }],
        toMerge: [{ repo: "/repos/orders", number: 7 }],
      }),
    ),
  ).toEqual({
    reasons: [{ text: "orders: no pull request", kind: "forceable" }],
    toMerge: [{ repo: "/repos/orders", number: 7 }],
  });
  // A 409 without a toMerge still opens the dialog, with nothing to merge.
  expect(completionRefusal(failure(409, { reasons: [{ text: "x", kind: "hard" }] }))).toEqual({
    reasons: [{ text: "x", kind: "hard" }],
    toMerge: [],
  });
  // No reasons, or not a 409: banner news, not a dialog.
  expect(completionRefusal(failure(409, { reasons: [] }))).toBeUndefined();
  expect(completionRefusal(failure(400, { reasons: [{ text: "x", kind: "hard" }] }))).toBeUndefined();
  expect(forceQuestion(failure(409, { needsForce: ["orders"] }))).toEqual(["orders"]);
  expect(
    forceQuestion(
      failure(409, {
        needsForce: ["orders"],
        reasons: [{ repository: "orders", text: "untracked files: build/" }],
      }),
    ),
  ).toEqual(["orders: untracked files: build/"]);
  expect(forceQuestion(failure(409, { needsForce: [] }))).toBeUndefined();
  expect(forceQuestion(failure(400, { needsForce: ["orders"] }))).toBeUndefined();
});
test("retryBody: a retry keeps the forced mode the journal recorded", async () => {
  const { retryBody } = await import("../src/dashboard/client/CompletionCard.tsx");
  expect(retryBody(null)).toEqual({});
  expect(retryBody({ startedAt: "t", forced: true, steps: [] })).toEqual({ force: true });
  expect(retryBody({ startedAt: "t", forced: false, steps: [] })).toEqual({});
});
test("changeActions: one menu for every change, with the endings last and apart", () => {
  const noop = (): void => {};
  const base = {
    completing: false,
    cancelling: false,
    completion: undefined,
    onRename: noop,
    onCopyDescription: noop,
    onComplete: noop,
    onCancel: noop,
  };
  // The name, the copy, then the two endings — Complete and Cancel — whatever phase the change
  // is in. The menu's one dividing line is not here: it separates these from the window's
  // scripts and prompts, which follow them (packages/ui-corvi/src/scripts-and-prompts/menu.ts).
  const actions = changeActions(base);
  expect(actions.map((a) => a.label)).toEqual([
    "Rename change",
    "Copy PR description",
    "Complete change",
    "Cancel change",
  ]);
  expect(actions.filter((a) => a.separated)).toEqual([]);
  expect(actions.at(-1)?.title).toContain("nothing is merged");
  // The readiness poll is the hover's orientation; the click re-checks.
  const ready = changeActions({ ...base, completion: { ready: true, reasons: [], tagged: [], toMerge: [] } });
  expect(ready.find((a) => a.label === "Complete change")?.title).toBe("Ready to complete");
  // A phase write in flight holds Complete back: its answer decides whether completing is even
  // possible, so the completion must not race it.
  const moving = changeActions({ ...base, moving: true });
  expect(moving.find((action) => action.label === "Complete change")?.disabled).toBe(true);
  // The busy words follow the flags.
  const busy = changeActions({ ...base, completing: true, cancelling: true });
  expect(busy.map((a) => a.label)).toEqual([
    "Rename change",
    "Copy PR description",
    "Completing…",
    "Cancelling…",
  ]);
  expect(busy.find((a) => a.label === "Cancelling…")?.disabled).toBe(true);
});
test("an idea's page offers the same state menu and actions as any other change", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ChangeControls } = await import("../src/change-page/client/ChangeControls.tsx");
  // An idea as the server records one: no repositories yet, in Ideation.
  const idea: Change = {
    id: "idea-ui",
    branch: "idea-ui",
    checkouts: [],
    createdAt: "2026-12-01T09:00:00.000Z",
    state: "Ideation",
  };
  const html = renderToStaticMarkup(
    createElement(ChangeControls, {
      change: idea,
      // The same menu every change gets: no idea branch, no Start work.
      actions: changeActions({
        completing: false,
        cancelling: false,
        completion: undefined,
        onRename: () => {},
        onCopyDescription: () => {},
        onComplete: () => {},
        onCancel: () => {},
      }),
      draft: null,
      onDraft: () => {},
      onRename: () => {},
      onState: () => {},
    }),
  );
  // The state is the dropdown, as for any other phase — not the static chip an unavailable
  // workspace shows — and the actions are the change's own menu.
  expect(html).toContain(`class="state `);
  expect(html).toContain("Ideation");
  expect(html).not.toContain("state-chip");
  expect(html).toContain("Actions");
});
