/**
 * CLI command grammar, usage strings, group help, pre-discovery validation, and change-scope
 * classification.
 */
import { CliFailure, EXIT } from "./errors.ts";

/** The command shapes, checked before discovery so a typo is usage (2) rather than "no server". */
export const COMMANDS: Readonly<Record<string, readonly string[]>> = {
  change: ["list", "create", "show", "complete", "cancel", "phase", "repository"],
  action: ["list", "run", "profile"],
  subagent: ["list", "show", "create", "open", "close", "send", "await", "result", "next", "turn", "profile"],
  harness: ["list", "profile"],
  status: ["working", "waiting", "clear"],
  workspace: ["list"],
};

const PROFILE_COMMANDS: readonly string[] = ["list", "write", "delete"];
const HARNESS_PROFILE_COMMANDS: readonly string[] = ["list", "show", "write", "delete"];
const REPOSITORY_COMMANDS: readonly string[] = ["list", "add", "remove"];

export const USAGE = `corvi — control a change from the command line

usage: corvi [--json] [--change <id>] [--server <url>] <group> <command> [args]

  change list                          every change
  change create <id> --title <title> [--branch <name>] [--workspace <id>]
                                       make a new idea, then print the next steps
  change show                          this change's record
  change complete [--force]            merge and close it
  change cancel [--force]              abandon it, keeping what others can see
  change phase <Ideation|Implementation|Verification|Blocked>
  change repository list               the change's repositories, with the names remove takes
  change repository add <path> [--location new|original] [--branch change|current|existing]
                       [--branch-name <name>] [--base <ref>] [--target <ref>] [--force]
                                       add one, or set a changed one up again
  change repository remove <name> [--force]
                                       drop one by the name repository list prints
  action list                          the actions this change may run
  action run <key> [--window <id>]     run one
  action profile list|write|delete     the action files behind them

  status working|waiting|clear [--name N] [--session-name S] [--message M]
                                       this host session's agent status (identity from the pty)

  subagent list                        the change's subagents and their state
  subagent show <id>                   one subagent
  subagent profile list                the profiles this change can run (their keys)
  subagent profile write|delete        add, replace or remove a profile file
  subagent create <profile> [--prompt "…"]
                                       create, open and send the first message
  subagent open <id> | close <id>      presence only; never starts work
  subagent send <id> "…"               append a message and deliver it as a turn
  subagent await [<id>…] [--any|--all]
                                       block until one (or all) can be processed
  subagent await <id> --turn <n>       block until that one named turn is settled
  subagent result <id> [--turn <n>]    the latest subagent message, or turn n's reply
  subagent next --subagent <id>        extension-facing: await the next inbound message
  subagent turn --subagent <id> [--in-reply-to <n>] "…"
                                       extension-facing: relay a settled reply, naming the
                                       inbound message it answers

  harness list                        the programs (pi, opencode, claude) and their built-in profiles
  harness profile list                the harness profiles this change can use (their keys)
  harness profile show <key>          one profile's resolved view
  harness profile write|delete <id> --scope global|workspace|repository
                                       add, replace or remove a harness profile file

  workspace list                       configured local and remote workspaces

Each group prints its own usage: corvi change, corvi action, corvi subagent, corvi harness, corvi workspace.

  --json            machine-readable output (one JSON value)
  --change <id>     the change; defaults to CORVI_CHANGE_ID, then the nearest change.json
  --server <url>    the server; defaults to CORVI_URL, the app's record, then 127.0.0.1:4000

exit codes: 0 ok · 1 failure · 2 usage · 3 no server · 4 refused · 5 lost · 6 timeout
`;

export const GROUP_HELP: Readonly<Record<string, string>> = {
  change: `corvi change — this change's record and lifecycle

usage: corvi change <command> [args]

  list                          every change
  create <id> --title <title> [--branch <name>] [--workspace <id>]
                                make a new idea, then print the next steps
  show                          this change's record
  complete [--force]            merge and close it
  cancel [--force]              abandon it, keeping what others can see
  phase <Ideation|Implementation|Verification|Blocked>
  repository list               the repositories, with the names remove takes
  repository add <path> [--location new|original] [--branch change|current|existing]
                 [--branch-name <name>] [--base <ref>] [--target <ref>] [--force]
                                add one, or set a changed one up again
  repository remove <name> [--force]
                                drop one by the name repository list prints
`,
  action: `corvi action — the actions this change may run, and the files behind them

usage: corvi action <command> [args]

  list                          the actions this change may run (their keys)
  run <key> [--window <id>]     run one

  profile list                  the action files, as written (with their problems)
  profile write <id> --scope <global|workspace|repository> [--workspace <id>] [--repository <name>] [--from <file>]
                                add or replace one; text from --from, or stdin
  profile delete <id> --scope <global|workspace|repository> [--workspace <id>] [--repository <name>]
                                remove one

A repository action is a file in the change's checkout — <checkout>/.corvi/actions/<id>.md —
written with --scope repository --repository <name> (or directly with your own tools); it shows
up in 'action list'.
`,
  status: `corvi status — report this host session's agent status

usage: corvi status <working|waiting|clear> [--name <agent>] [--session-name <name>] [--message <text>]

The session id and incarnation come from the environment (CORVI_SESSION_ID,
CORVI_SESSION_INCARNATION); outside a Corvi host session there is nothing to report to.
`,
  harness: `corvi harness — the programs a pane can run, and the profiles that configure them

usage: corvi harness <command> [args]

  list                          the programs (pi, opencode, claude) and their built-in profiles
  profile list                  the harness profiles this change can use (their keys)
  profile show <key>            one profile's resolved view: chain, sections, warnings
  profile write <id> --scope <global|workspace|repository> [--workspace <id>] [--repository <name>] [--from <file>]
                                add or replace one; text from --from, or stdin
  profile delete <id> --scope <global|workspace|repository> [--workspace <id>] [--repository <name>]
                                remove one

A harness is the program a pane runs: pi, opencode or claude (Claude Code). A harness profile is
one Markdown file describing an environment: frontmatter for it (harness, basedOnHarnessProfile,
model, effort, enabledModels, instructions, extensions/skills/packages/mcp), the body for notes. A
repository profile is <checkout>/.corvi/harnesses/<id>.md. Every Corvi pane starts Pi with a
generated agent directory for its profile; 'profile show' prints what that directory will contain.
opencode takes only the model, and claude the model and effort; claude cannot run a subagent yet.
`,
  subagent: `corvi subagent — persistent subagents for this change

usage: corvi subagent <command> [args]

  profile list                  the profiles this change can run (their keys)
  profile write <id> --scope <global|workspace|repository> [--workspace <id>] [--repository <name>] [--from <file>]
                                add or replace one; text from --from, or stdin
  profile delete <id> --scope <global|workspace|repository> [--workspace <id>] [--repository <name>]
                                remove one
  create <profile> [--prompt "…"]
                                create, open and send the first message
  list | show <id>              the change's subagents, and one of them
  open <id> | close <id>        presence only; never starts work
  send <id> "…"                 append a message and deliver it as a turn
  await [<id>…] [--any|--all]   block until one (or all) can be processed — idle or
                                waiting for input, or a reply for the current turn;
                                after five minutes it answers timeout (exit 6), so you
                                can check in on them and await again
  await <id> --turn <n>         block until that one named turn is settled
  result <id> [--turn <n>]      the latest subagent message, or turn n's reply

To delegate work:

  corvi subagent profile list
  corvi subagent create global:reviewer --prompt "Review the plan and the diff"  # prints (message n)
  corvi subagent send <id> "…"          # prints (message n): the turn to await
  corvi subagent await <id> --turn <n>  # until turn n is settled (or its window is lost)
  corvi subagent result <id> --turn <n> # the reply that answers turn n

  Await the turn you sent; do not poll show/result with sleeps.

A profile is one Markdown file (frontmatter: label, harness; body: the initial prompt).
A repository profile is a file in the change's checkout — <checkout>/.corvi/subagents/<id>.md —
written with --scope repository --repository <name> (or directly with your own tools).

Extension-facing: next --subagent <id>, turn --subagent <id> [--in-reply-to <n>] "…".
`,
  workspace: `corvi workspace — configured local and remote workspaces

usage: corvi workspace <command>

  list                          configured local and remote workspaces
`,
};

export const validateCommand = (positionals: readonly string[]): void => {
  const [group, command, sub] = positionals;
  const commands = group === undefined || !Object.hasOwn(COMMANDS, group) ? undefined : COMMANDS[group];
  if (commands === undefined) throw new CliFailure(`unknown command: ${group ?? ""}`.trim(), EXIT.usage);
  if (command === undefined) {
    throw new CliFailure(`${group} needs a command: ${commands.join(", ")}`, EXIT.usage);
  }
  if (!commands.includes(command)) {
    throw new CliFailure(
      group === "harness"
        ? `unknown harness command: ${command}`
        : `${group} needs a command: ${commands.join(", ")}`,
      EXIT.usage,
    );
  }
  if (
    (group === "action" || group === "subagent") &&
    command === "profile" &&
    sub !== undefined &&
    !PROFILE_COMMANDS.includes(sub)
  ) {
    throw new CliFailure(`unknown profile command: ${sub}`, EXIT.usage);
  }
  if (
    group === "harness" &&
    command === "profile" &&
    sub !== undefined &&
    !HARNESS_PROFILE_COMMANDS.includes(sub)
  ) {
    throw new CliFailure(`unknown harness profile command: ${sub}`, EXIT.usage);
  }
  if (command === "repository" && sub !== undefined && !REPOSITORY_COMMANDS.includes(sub)) {
    throw new CliFailure(`unknown repository command: ${sub}`, EXIT.usage);
  }
};

/** Whether a command operates on a change, so discovery prefers the server owning that change. */
export const needsChange = (positionals: readonly string[]): boolean => {
  const [group, command] = positionals;
  if (group === "change") return command !== "list" && command !== "create";
  if (group === "action") return true;
  if (group === "subagent") return true;
  if (group === "harness") return true;
  return false;
};
