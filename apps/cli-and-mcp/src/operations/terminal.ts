/** A change's terminal windows, for reading: which there are, and what a pane shows. An agent looks
 * at a command it started, or at a pane that does not answer, without attaching to it. */
import { Schema } from "effect";

import type { TerminalScreenDto, TerminalWindowDto } from "@corvi/contracts/api";
import { SCREEN_MAX_LINES } from "@corvi/contracts/terminal";

import { done, inChange } from "./shared.ts";
import { operation } from "./types.ts";

/** How many rows above the screen a read includes: the same parameter wherever a pane is read. */
export const LinesParameter = Schema.optionalKey(
  Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: SCREEN_MAX_LINES }))),
).annotate({
  description: `how many rows of scrollback to print above the screen, 0 to ${SCREEN_MAX_LINES} (default 0: the screen alone)`,
});

const endedText = (ended: NonNullable<TerminalScreenDto["ended"]>): string => {
  const cause =
    ended.signal !== undefined && ended.signal !== 0
      ? ` (signal ${ended.signal})`
      : ended.exitCode !== undefined
        ? ` (exit code ${ended.exitCode})`
        : "";
  return `, ended${ended.at === undefined ? "" : ` at ${ended.at}`}${cause}: its last screen`;
};

/** A pane's screen for reading: a line that says which pane it is, its size and how much is above,
 * then the rows as they are drawn. */
export const screenText = (value: TerminalScreenDto): string => {
  const pane = value.pane === value.window ? "" : ` pane ${value.pane}`;
  const above = value.scrollbackRows - value.scrollback.length;
  const more = above > 0 ? `, ${above} more rows above` : "";
  const ended = value.ended === undefined ? "" : endedText(value.ended);
  const rows = [...value.scrollback, ...value.screen];
  return [
    `window ${value.window}${pane} (${value.cols}x${value.rows}${more})${ended}`,
    ...(rows.length === 0 ? ["(the screen is empty)"] : rows),
  ].join("\n");
};

const windowLine = (window: TerminalWindowDto): string => {
  const panes = window.panes.length > 1 ? `\tpanes ${window.panes.join(",")}` : "";
  return `${window.id}\t${window.label}\t${window.detail}${window.active ? "\tactive" : ""}${panes}`;
};

export const terminalList = operation({
  name: "terminal.list",
  cliPath: ["terminal", "list"],
  audience: { agent: "terminal" },
  summary: "this change's terminal windows: id, name, what runs in each, and which is active",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const windows = await context.client.terminals.windows(inChange(context));
    return done(windows, windows.length === 0 ? "no terminal windows" : windows.map(windowLine).join("\n"));
  },
});

export const terminalScreen = operation({
  name: "terminal.screen",
  cliPath: ["terminal", "screen"],
  audience: { agent: "terminal" },
  summary: "what a terminal window shows now, as text (or last showed, when it ended recently)",
  scope: "change",
  parameters: Schema.Struct({
    window: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description: "the window's id, as terminal list prints it (default: the active window)",
    }),
    pane: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description: "one pane of a split window, by its id (a window alone reads its focused pane)",
    }),
    lines: LinesParameter,
  }),
  check: (params, name) =>
    params.window !== undefined && params.pane !== undefined
      ? `give ${name("window")} or ${name("pane")}, not both`
      : undefined,
  run: async (context, params) => {
    const value = await context.client.terminals.screen(inChange(context), params);
    return done(value, screenText(value));
  },
});

export const TERMINAL_OPERATIONS = [terminalList, terminalScreen] as const;
