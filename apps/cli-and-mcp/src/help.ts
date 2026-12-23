/**
 * The CLI's usage text, generated from the operation table: one line per operation (its words,
 * positionals and flags, then its summary), grouped, with each group's own notes. Nothing here
 * restates a command, so the help cannot drift from what the CLI accepts.
 */
import { QUESTION_HEADER_LENGTH } from "@corvi/contracts/questions";

import { commandsUnder, operationAt, TEXT_FLAG } from "./command.ts";
import { OPERATIONS, parameterSpecs, type AnyOperation } from "./operations/index.ts";

const kebab = (key: string): string => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** One operation's synopsis after its words: `<id> [--force]`, `--title <title> [--branch <branch>]`. */
const synopsis = (op: AnyOperation): string => {
  const specs = parameterSpecs(op);
  const parts: string[] = [];
  for (const key of op.cli?.positionals ?? []) {
    const spec = specs.find((one) => one.key === key)!;
    const name = `<${kebab(key)}>`;
    parts.push(spec.type === "array" ? `[${name}…]` : spec.required ? name : `[${name}]`);
  }
  for (const spec of specs) {
    if (op.cli?.positionals?.includes(spec.key)) continue;
    if (spec.key === op.cli?.text) {
      parts.push(`[--${TEXT_FLAG} <file>]`);
      continue;
    }
    const flag = `--${kebab(spec.key)}`;
    const value =
      spec.type === "boolean"
        ? ""
        : ` ${spec.values === undefined ? `<${kebab(spec.key)}>` : spec.values.join("|")}`;
    parts.push(spec.required ? `${flag}${value}` : `[${flag}${value}]`);
  }
  return parts.join(" ");
};

const COLUMN = 38;

/** A usage line: the command, then its summary in a column (or on the next line when long). */
const usageLine = (words: readonly string[], op: AnyOperation, indent: string): string => {
  const command = `${indent}${[...words, synopsis(op)].filter((part) => part !== "").join(" ")}`;
  const summary = op.audience === "integration" ? `${op.summary} (integrations)` : op.summary;
  return command.length < COLUMN - 1
    ? `${command.padEnd(COLUMN)}${summary}`
    : `${command}\n${" ".repeat(COLUMN)}${summary}`;
};

type Group = { readonly name: string; readonly title: string; readonly notes?: string };

const GROUPS: readonly Group[] = [
  { name: "change", title: "this change's record and lifecycle" },
  {
    name: "script",
    title: "the scripts this change may run: shell commands, each a <name>.script.md file",
    notes: `A repository's scripts are in the change's checkout, under <checkout>/.corvi/ in any folder;
they show up in 'script list' unless their frontmatter says enabled: false, which turns them off.
'script files' lists every script file with its problems. Files are made, edited and moved in the
Configuration view (a checkout's in the change's Files tab), or with your own tools.`,
  },
  {
    name: "prompt",
    title: "the prompts this change may send to an agent, each a <name>.prompt.md file",
    notes: `A repository's prompts are in the change's checkout, under <checkout>/.corvi/ in any folder;
they show up in 'prompt list' unless their frontmatter says enabled: false, which turns them off.
'prompt files' lists every prompt file with its problems. Files are made, edited and moved in the
Configuration view (a checkout's in the change's Files tab), or with your own tools.`,
  },
  {
    name: "terminal",
    title: "this change's terminal windows, to read",
    notes: `screen prints a window as text: the rows as they are drawn, with --lines <n> for the scrollback above
them. It only looks: nothing is typed or resized, and a page that has the terminal open keeps it. Without
--window it reads the active window. A window that ended still prints what it last showed: Corvi keeps
that for the 64 that ended last, until it restarts. For a subagent's pane: corvi subagent screen <id>;
for the feedback orchestrator's: corvi orchestrator screen.`,
  },
  {
    name: "browser",
    title: "web pages shown as tabs of this change, beside its terminal windows",
    notes: `A tab opened here lands at the end of the change's tab row and does not take the screen. Only
http and https pages open; a bare host is completed (localhost:3000 opens http://localhost:3000).
In the app a tab shows any site; in a browser, a site that refuses to be framed shows an error,
and the tab's "open in your browser" is the way to it.
screenshot and text read a tab back, to check what a dev server shows: the Corvi app reads it, so
a window of the app must show this change (a browser cannot read its tabs), and only a page on this
machine's loopback (localhost, 127.0.0.1, [::1]) or a private network address (10.x, 172.16-31.x,
192.168.x) is read, never a site on the internet signed in to in the tabs' profile. screenshot saves a PNG in the change's directory and prints its path.`,
  },
  {
    name: "subagent",
    title: "persistent subagents for this change",
    notes: `A subagent can be named by --subagent <id> wherever it is a positional. await waits up to
--wait-seconds (300 by default, 1800 at most, 0 to check how they stand now), then answers timeout
(exit 6) with how each subagent stands: one still working is normal, so await again. A harness
cuts a foreground shell command off long before 1800 seconds (some after 600). Where yours
runs a shell in the background and wakes you when it exits, run the await there with
--wait-seconds 1800; otherwise keep each wait under your shell's limit and await again. Run it
unpiped: \`| tail\` ends with its own exit code, so a timeout would read as an answer.

To delegate work:

  corvi subagent profile list
  corvi subagent create reviewer --prompt "Review the plan and the diff"  # prints (message n)
  corvi subagent send <id> "…"          # or --prompt "…"; prints (message n): the turn to await
  corvi subagent await <id> --turn <n>  # until turn n is settled (or its window is lost)
  corvi subagent result <id> --turn <n> # the reply that answers turn n

  Await the turn you sent: n is the message number create or send printed (and the await call
  they print), not a count of turns. await <id> without --turn waits for the latest message sent.
  Do not poll show/result with sleeps. An await keeps waiting through a server that is briefly
  out of reach.
  failed (exit 5) is a turn that gave no answer, with the harness's reason (a usage limit, an API
  error): use another profile, or send again once the cause is gone.

A profile is one Markdown file (frontmatter: label, harness; body: the initial prompt).
enabled: false turns a profile off: it is not listed here and create refuses it.
A profile file is <name>.subagent.md; a repository's are in the change's checkout, under
<checkout>/.corvi/ in any folder. Files are made and edited in the Configuration view (a
checkout's in the change's Files tab), or with your own tools.`,
  },
  {
    name: "harness",
    title: "the programs a pane can run, and the profiles that configure them",
    notes: `A harness is the program a pane runs; 'harness list' names the ones this server has, their
built-in profiles, and which can run on its machine (installed, and not turned off in Settings ›
Harnesses). A harness profile is one Markdown file describing an environment: frontmatter for it
(harness, basedOnHarnessProfile, model, effort, enabledModels, instructions,
extensions/skills/packages/mcp, enabled), the body for notes. enabled: false keeps a profile out of
the selectors; it still works as another profile's base. A profile file is <name>.harness.md, a
repository's anywhere under <checkout>/.corvi/. A harness that reads a generated directory gets one
for its profile, and 'profile show' prints what it will contain; the others take what their
command line takes, and 'profile show' warns about a field one ignores.`,
  },
  {
    name: "workflow",
    title: "this change's workflow: the steps to follow, where it is, and the graph",
    notes: `Read 'workflow show' once for the whole workflow and 'workflow step' for the step you are at;
finish a step with 'workflow done [outcome] "note"', which moves on (or halts, if the next step
waits for a person) and answers with the step it leads to, as 'workflow proceed' does: no need to
call 'workflow step' after them. On a step without named outcomes, 'workflow done "…"' takes the text
as the note. Edits to the graph (add, remove, connect, disconnect, instructions) apply to this
change's own copy, never to the template it came from. 'workflow off' sets it aside while the user
works by hand — it keeps its place and history — and 'workflow on' picks it up again.`,
  },
  { name: "workspace", title: "configured local and remote workspaces" },
  {
    name: "machine",
    title: "where a change's terminals, scripts and subagents can run",
    notes: `Work runs in a pool of a machine: this one ("local"), or another that was added. A script run and
a subagent are placed with --on <machine>/<pool> (or <machine>, for its first pool), and with
--backend host|container and --container <profile>, over what the change and the workspace say. What
cannot run where it was asked is refused, never run elsewhere: a workspace uses only its own pools.
A container is an environment, not a sandbox: the agent in it has the change's files and your login.
A pool may limit how many sessions work and are open at once, whatever workspace they are for. When it
is full, or its machine is away, 'script run' (of a script that starts a window) and 'subagent create',
'send' and 'open' say that the work waits; it starts by itself, oldest first. 'machine list' shows the pools and their queues.
'corvi machine join <address> <code>' adds the machine it is run on to another Corvi: that one's Machines page
shows the command. 'corvi machine join' alone starts it again with this shell's PATH, and 'corvi machine leave'
ends it.`,
  },
  { name: "setup", title: "the reusable workflow template and workflow step files" },
  { name: "events", title: "what happened: agents, terminals, changes, workflows, questions and feedback" },
  { name: "feedback", title: "issues, improvements and ideas for this workspace" },
  {
    name: "inbox",
    title: "this change's questions for its user, and the answers that come back",
    notes: `For a change whose workflow says questions: corvi. ask posts questions and returns at once: go on
working on your recommendations. The questions are JSON, from --from <file> or stdin:

  [{ "question": "Which store?", "header": "Store",
     "options": [{ "label": "SQLite", "description": "One file.", "recommended": true },
                 { "label": "Postgres", "description": "A server to run." }] }]

One to four questions, two to four options each, exactly one recommended. A header is a short label,
at most ${QUESTION_HEADER_LENGTH} characters. The user answers on Corvi's Questions page. An answer that differs from
your recommendation is announced after a later command's output; 'inbox read' prints the unread
answers and marks them read.`,
  },
  {
    name: "orchestrator",
    title: "the feedback orchestrator: the pickup queue, the changes it started, and the cap",
    notes: `The orchestrator is an agent started from the Feedback page; these are the operations it works
with, and they work from any shell. An entry is queued by marking it for automated pickup on the
Feedback page, which names the workflow its change follows. start turns one into a change, attaches
that workflow and starts an agent on it, and is refused (exit 4) when no slot is free: at most
orchestratorMaxActive (a setting, 3 unless set) of the changes it started may have an agent working,
and at most orchestratorMaxOpen (no limit unless set) may be open, working or waiting. A change whose
agent stopped keeps its slot for orchestratorCooldownSeconds (60 unless set).
await answers timeout (exit 6) after five minutes; pass --since the revision status printed, so a
change between the two is not missed.`,
  },
  {
    name: "status",
    title: "report this host session's agent status",
    notes: `The session id and incarnation come from the environment (CORVI_SESSION_ID,
CORVI_SESSION_INCARNATION); outside a Corvi host session there is nothing to report to.`,
  },
];

const operationsIn = (group: string): readonly AnyOperation[] =>
  OPERATIONS.filter((op) => op.cliPath[0] === group);

/** The command shapes: each group's command words, as the table defines them. */
export const COMMANDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  GROUPS.map((group) => [group.name, commandsUnder([group.name])]),
);

const groupHelp = (group: Group): string =>
  [
    `corvi ${group.name} — ${group.title}`,
    "",
    `usage: corvi ${group.name} ${operationsIn(group.name).length === 1 && operationsIn(group.name)[0]!.cliPath.length === 1 ? "[args]" : "<command> [args]"}`,
    "",
    ...operationsIn(group.name).map((op) => usageLine(op.cliPath.slice(1), op, "  ")),
    ...(group.notes === undefined ? [] : ["", group.notes]),
    "",
  ].join("\n");

export const GROUP_HELP: Readonly<Record<string, string>> = Object.fromEntries(
  GROUPS.map((group) => [group.name, groupHelp(group)]),
);

export const USAGE = [
  "corvi — control a change from the command line",
  "",
  "usage: corvi [--json] [--change <id>] [--server <url>] <group> <command> [args]",
  "",
  ...GROUPS.flatMap((group) => [
    ...operationsIn(group.name).map((op) => usageLine(op.cliPath, op, "  ")),
    "",
  ]),
  "  mcp                                 serve the agent operations as an MCP server over stdio",
  "                                      (Corvi's harness integrations start it in every pane)",
  "",
  `Each group prints its own usage: ${GROUPS.map((group) => `corvi ${group.name}`).join(", ")}.`,
  "",
  "  --json            machine-readable output (one JSON value)",
  "  --change <id>     the change; defaults to CORVI_CHANGE_ID, then the nearest change.json",
  "  --server <url>    the server; defaults to CORVI_URL, the app's record, then 127.0.0.1:4000",
  "",
  "exit codes: 0 ok · 1 failure · 2 usage · 3 no server · 4 refused · 5 lost · 6 timeout",
  "",
].join("\n");

/** Whether a command operates on a change, so discovery prefers the server owning that change. */
export const needsChange = (positionals: readonly string[]): boolean =>
  operationAt(positionals)?.operation.scope === "change";
