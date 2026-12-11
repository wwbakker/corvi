import { expect, test } from "bun:test";

import type { RawWindow } from "@corvi/contracts/terminal";
import {
  COMMAND_ACTION_OPTION,
  COMMAND_EXIT_OPTION,
  COMMAND_NOTIFY_OPTION,
  endedWell,
} from "@corvi/terminals/model";
import { commandWindowPresenter } from "@corvi/terminals/presenter";

/** A window's raw facts, with the wrapper's option names the presenter reads. */
const window = (options: Record<string, string>): RawWindow => ({
  index: 1,
  id: "@9",
  name: "wrap",
  command: "sh",
  active: true,
  activity: false,
  directory: "demo",
  named: false,
  options,
  panes: ["@9"],
  activePane: "@9",
});

test("a window Corvi did not set up is not this presenter's", () => {
  expect(commandWindowPresenter.present(window({}))).toBeUndefined();
});

test("a running command is busy and says nothing yet", () => {
  const said = commandWindowPresenter.present(window({ [COMMAND_ACTION_OPTION]: "Run the tests" }));
  expect(said).toMatchObject({ label: "Run the tests", busy: true, state: "ok", attention: false });
  expect(said?.note).toBeUndefined();
});

test("a notified run wants you when it ends, and says how it ended", () => {
  const said = commandWindowPresenter.present(
    window({
      [COMMAND_ACTION_OPTION]: "Run the tests",
      [COMMAND_EXIT_OPTION]: "3",
      [COMMAND_NOTIFY_OPTION]: "1",
    }),
  );
  expect(said).toEqual({
    label: "Run the tests",
    running: "finished",
    state: "idle",
    busy: false,
    attention: true,
    note: "finished with exit code 3",
  });
});

test("a run that calls you on failure wants you only when it failed", () => {
  const ended = (exit: string): ReturnType<typeof commandWindowPresenter.present> =>
    commandWindowPresenter.present(
      window({
        [COMMAND_ACTION_OPTION]: "Set up",
        [COMMAND_EXIT_OPTION]: exit,
        [COMMAND_NOTIFY_OPTION]: "failure",
      }),
    );
  expect(ended("3")?.attention).toBe(true);
  expect(ended("0")?.attention).toBe(false);
  expect(ended("0")?.note).toBe("finished with exit code 0");
});

test("keeping a window is not calling you", () => {
  const said = commandWindowPresenter.present(
    window({ [COMMAND_ACTION_OPTION]: "Peek", [COMMAND_EXIT_OPTION]: "0" }),
  );
  expect(said?.attention).toBe(false);
  expect(said?.note).toBe("finished with exit code 0");
});

test("a half-written exit code reads as still running", () => {
  const said = commandWindowPresenter.present(
    window({ [COMMAND_ACTION_OPTION]: "Peek", [COMMAND_EXIT_OPTION]: "3x" }),
  );
  expect(said?.busy).toBe(true);
  expect(said?.attention).toBe(false);
});

test("only an exit code of 0 without a signal ended well; an unknown one did not", () => {
  expect(endedWell({ exitCode: 0 })).toBe(true);
  expect(endedWell({ exitCode: 0, signal: 0 })).toBe(true);
  expect(endedWell({ exitCode: 3, signal: 0 })).toBe(false);
  expect(endedWell({ exitCode: 0, signal: 1 })).toBe(false);
  expect(endedWell({})).toBe(false);
});
