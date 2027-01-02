# Configuration

Corvi reads `~/.config/corvi/config.json` on macOS and Linux and `%APPDATA%\corvi\config.json` on Windows;
`CORVI_CONFIG` overrides its location. The settings pages edit the same file.

```json
{
  "changesRoot": "~/corvi/changes",
  "archiveRoot": "~/corvi/changes-archive",
  "repositoriesDirectory": "~/Repos",
  "extensions": ["git", "github", "jira", "azure-devops"],
  "extensionSettings": {
    "jira": {
      "server": "https://example.atlassian.net",
      "email": "you@example.com",
      "project": "PROJ",
      "tokenEnv": "JIRA_API_TOKEN"
    },
    "azure-devops": { "organization": "", "project": "" }
  },
  "worktreeCopy": [".idea", ".bsp", ".bloop", ".scala-build", ".metals", ".vscode"],
  "env": { "GH_CONFIG_DIR": "~/.config/gh" },
  "remoteAccess": { "enabled": true, "port": 4110 },
  "devices": [
    {
      "id": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
      "name": "Laptop",
      "tokenHash": "…",
      "createdAt": "2026-01-01T00:00:00.000Z",
      "lastSeenAt": "2026-01-02T09:00:00.000Z"
    }
  ],
  "workspaces": [
    {
      "id": "acme",
      "name": "Acme",
      "settings": {
        "repositoriesDirectory": "~/Repos/acme",
        "extensionSettings": {
          "jira": { "server": "https://acme.atlassian.net", "tokenEnv": "JIRA_TOKEN_ACME" }
        },
        "env": { "GH_CONFIG_DIR": "~/.config/gh-client", "AZURE_CONFIG_DIR": "~/.azure-client" }
      }
    },
    {
      "id": "remote-acme",
      "name": "Acme (other machine)",
      "remote": {
        "url": "https://other-machine.tailnet.ts.net",
        "workspace": "acme"
      }
    }
  ]
}
```

## Settings and levels

The theme is not a setting in this file: it is a preference of this computer's window, chosen in
**Settings → Appearance & Behavior → Appearance** (see [themes](interface.md#themes)).

Every setting but `historyRemote` exists at two levels: at the top of the file, for all workspaces, and inside a
workspace's `settings`, where it overrides the other key by key. A project says two of them for itself, in its
[`PROJECT.md`](interface.md#projects). Each level has its own [settings page](interface.md#settings). The settings are:

- `changesRoot`: one directory per active change.
- `archiveRoot`: completed and cancelled change records/documents.
- `repositoriesDirectory`: where choosing a repository starts, your home unless set. It is
  not a boundary: you can go up to `/`.
- `worktreeCopy`: directory names to copy into new worktrees; see
  [what a new worktree inherits](changes.md#what-a-new-worktree-inherits).
- `planTemplate`: the starting text of a new idea's `PLAN.md`, seeded into the wizard's plan
  editor. Literal Markdown, nothing substituted. The shipped default is a lone `# `, a heading with no
  title. An empty value leaves new plans empty.
- `notificationSound`: whether a notification plays the system sound. Absent means yes. `false`
  silences every kind of event, whatever `notifications` says.
- `notifications`: how each kind of [event](interface.md#events) tells you, by its name, as in
  `{"agent.done": "toast", "change.completed": "silent"}`. A level is `off`, `toast` (a message
  inside Corvi only), `silent` (a desktop notification without sound) or `sound` (one with sound).
  Absent, `agent.input`, `agent.done`, `script.ended`, `question.asked` and `schedule.approval` are `sound`,
  `schedule.failed` and `history.failed` are `silent` and every other kind is `off`. A
  workspace overrides the kinds it names and inherits the rest. The names are the ones
  `corvi events list` prints.
- `contextMenu`: whether right-clicking a link, a terminal, its tab or a text you edit shows a menu. Absent means yes.
- `terminalLinkClick`, `pageLinkClick`: what a left click on a web link does in a terminal, and in
  Corvi's own pages: `external` (it opens in your browser; the default) or `none`. A value Corvi does not know,
  such as `tab` of older versions, reads as the default. See [Links](interface.md#links).
- `extensions`: which of the included integrations exist at this level. Absent means all of
  them; an empty list means none. See [integrations](integrations.md).
- `extensionSettings`: the settings the extensions declare, under their own name.
- `historyRemote`: the address of the repository that [the history of plans, answers and
  feedback](changes.md#earlier-versions-of-plans-and-answers) is pushed to. Only in a workspace's `settings`: each needs one of
  its own. Absent, that history stays on this computer.
- `env`: environment variables added to every `gh`, `az` and Jira call made at this level.
- `disabledHarnesses`: the harnesses turned off at this level, by id (`["antigravity"]`). A
  workspace's list replaces the one for all, as `extensions` does: it can turn a harness off for
  itself, or back on. Absent means none is off. Edited under Settings → Workspace → Harnesses; see
  [harnesses and harness profiles](#harnesses-and-harness-profiles).

Top-level and machine-level — not settings, and with no workspace override — are also:

- `remoteAccess`: the external (remote-access) listener: `enabled` (off by default) and `port`
  (default `4110`). It is a second loopback listener an authenticated client on the tailnet can
  reach; see [local and remote access](#local-and-remote-access).
- `devices`: the devices paired to this machine, each with only a hash of its token. A device is
  this machine's trust, so it is not a workspace's; manage them under Settings → Remote → Devices.

One chain decides what applies to a piece of work:

1. an **environment variable** that names the setting wins at every level (see below);
2. the **workspace's** value;
3. the value **for all workspaces**;
4. the built-in **default**.

An empty or absent value means "not set" and hands the question to the next level; a set value
replaces the inherited one whole (a list is replaced, not merged). The record-shaped settings —
`extensionSettings` and `env` — resolve entry by entry: a workspace entry beats the one for all workspaces
for its key and leaves the others inherited. The exception is a secret setting (a Jira token,
say): its environment variable is a fallback rather than an override, so a stored token wins.

## The configuration files

Scripts, prompts, workflow steps and templates, harness profiles and subagent profiles are files. **Files**, on the page of a
[project](interface.md#projects) or a [workspace](interface.md#the-page-of-a-workspace), is a tree of them, with the open file's editor beside it. A file's extension says what it is:

| Extension | What it is |
| --- | --- |
| `.script.md` | a [script](#scripts-and-prompts): a shell command Corvi runs |
| `.prompt.md` | a [prompt](#scripts-and-prompts): text Corvi sends to an agent |
| `.query.md` | a [query script](#query-scripts): a graph on a project's Insights tab |
| `.step.md` | a workflow step |
| `.workflow.yaml` | a workflow template |
| `.harness.md` | a harness profile |
| `.subagent.md` | a subagent profile |
| `.principle.md` | a [design principle](#design-principles-and-decisions) |
| `.decision.md` | a [design decision](#design-principles-and-decisions) |
| `<name>/SKILL.md` | a [skill](#skills): the folder is the skill |

Any other file is yours and Corvi does not read it. The tree's top folders are the places files
live:

| Place | Where | Folders |
| --- | --- | --- |
| Examples | where Corvi is installed | none: the shipped files, by name, read-only, and [only to copy from](#the-examples) |
| A workspace | `~/.config/corvi/workspaces/<id>/` | any you make |
| A project | the [project](interface.md#projects)'s folder, `~/corvi/projects/<workspace-id>/<project-id>/` | any you make |
| A repository | `<checkout>/.corvi/`, and `<checkout>/docs/` for principles and decisions | any you make |

A workspace's files can be arranged in folders of your own: `review/strict.step.md` is as much a
workflow step as one at the top. A file for every workspace is a file in each: there is no place
above them. A repository's files are the checkout's own, edited in the change's **Files** tab (the
line under the tree links the active changes' tabs); they do not appear here. A remote
workspace's folder is read through its own server, the first time it is opened. The button at the end of
the tree's top row hides the tree to give the editor its room, and the rail it leaves shows it
again. Drag the edge between the two to size them. Both are remembered.

A file is named three ways wherever another file or a setting points to it: by its **name**
(`strict`) when that names one file, by its **path** in its place without the extension
(`review/strict`), or by its **key**, the path with its place in front:
`workspace:review/strict`, `project:review/strict`, `repository:<repo>:review/strict`. A name that two files share is not
guessed: the file pointing to it is marked, with the candidates, until it says which.

The most specific place wins: a repository's file is used before its change's project's, and that before the
workspace's. What a project's files reach is the project's own terminals and the changes that belong to it. A
repository you cloned into a project's folder is not part of its configuration.

**New…** (the **+** over the tree, or a folder's right-click menu) shows every type with its icon, which is the one it has in the tree
too, in the groups **Actions**, **Configuration** and **Others**. Click one and type a name: the file gets the extension and a starting text. A name with the extension of a
type in it is of that type, whichever you clicked before. With the keys, `↑` in the name goes to the types and the arrows go through them. In the **Files** tab of a change it is the same
for a checkout's `.corvi/` and `docs/`, with the types that Corvi reads there; in its other folders **New file** makes an empty file. For the first one of a
repository, type where it goes from the top of the checkout: `.corvi/greet.prompt.md` gets its starting text there too. Rename and move are the tree's own — the menu, `F2`, a drag, Cut and Paste —
and when files point to what moves (a template's `step:` or `workflow:`, a subagent's
`basedOnHarnessProfile:`, a workspace's or a project's setting such as `defaultWorkflow`, or a change's harness
profile selections) Corvi lists them first: **Move and rewrite** updates them in the same move, keeping the
form each used; **Move, leave them** leaves them pointing to the old name, marked until they are fixed.
**Copy to…**, in the menu of a file or a folder, copies it to the place you pick, a project or a workspace, under the same path. A file that
does not read is marked with why, as is one whose references do not resolve.

A file opens in an editor with its fields' documentation beside it, or under it where there is little room, and what is wrong with it above. **Form**, **Text** and, for a file that is prose,
[**View**](interface.md#reading-markdown) switch between views of the same draft. The form
rewrites only the field you change: your comments, the order of the keys and any key Corvi does not
read stay as written, and choosing a field's default removes it from the file. A workflow template opens
on the graph editor, with its YAML a click away; a new one has only **Start** and **End**.

In **Text**, the names of fields and the values that one can have are offered while you type. `↑` and `↓` choose, `Enter` or `Tab`
takes one and `Escape` closes the list. `Ctrl+.` (`Cmd+.` on macOS), or **Complete** in the menu of the text, shows it anywhere in the
fields. The names of other files are offered too, each in the shortest way that finds that file alone: after
`basedOnHarnessProfile:`, after the `id:` of a decision's `from`, and after `step:` and `workflow:` in the steps of a workflow template.
The items of `from` and `steps` have a dash each, with their fields under each other or in braces on the same line, or the whole list is on
one line: `from: [{ id: simplicity, because: … }]`.

What is wrong is underlined, as is a field that Corvi does not read, and a line under the text says why: of what is at the
cursor, or else of the first one, with **Go to it**. A name that finds no file, or several, is underlined once the file is saved. In a
workflow template that goes for all that is wrong, except for YAML that does not read.

**Save** writes against the version the file was opened at, so a file changed on disk since is not
overwritten. Leaving a file with unsaved edits asks first. **Cancel** drops the draft. What you
type while a save is on its way (**Saving…**) stays, unsaved.

### The examples

Corvi ships a few files to start with: the **Feature** workflow and its steps, the prompts **Send PLAN.md
instructions**, **Follow the workflow**, **Pick up feedback as orchestrator** and **Improve development speed and quality**, a reviewer
subagent, a bare Pi profile and five query scripts. They are in the folder
**Examples**, read-only and last under **Files** of every workspace and project. Corvi never uses them from there: a workspace has
only its own files, and no reference or setting can name an example.

- **A new workspace** gets a copy of each when you save it, unless you clear **Copy in Corvi's examples**
  under Settings › Contexts. The workspace every installation has gets them too.
- **Copy to…** in the menu of an example, or over the file, copies that one to a workspace or a project. One that has a file of that type
  and name already, in any folder, keeps it, and the copy is refused: delete yours first to start over from the example.
- A copy is a file like any other: edit it, move it, turn it off or delete it. A deleted one does not come back.

Over a file of a workspace or a project with the type and the name of an example, the editor says that it is a copy, and whether its text is still
the one that this Corvi ships. A later version's text never reaches your copy, and Corvi does not announce it. The file's menu has
**Compare with the example** and **Open the example**.

An agent that is started on a workflow is sent the prompt named `workflow`, and one that
[picks up feedback](interface.md#automated-pickup-and-the-orchestrator) the prompt named `orchestrator`. In a workspace without
that prompt it does not start; the window says so and offers to **Copy it in**. Both are sent whatever `enabled` and
`usableIn` say: those are about the menu and schedules.

**Compare with the example** (also a link above the file's editor) has two layouts, and Corvi remembers
which you chose: **Unified** shows your file with the example's lines above the ones you
changed, **Side by side** shows the example on the left and your file on the right. Your file is edited there as anywhere else. It
opens at the first difference, and the arrows over it go to the one before and after. **Use the example's** at a difference puts the
example's lines in place of yours; nothing is written until **Save**. Corvi does not record which version
a copy came from, so it cannot say which of the two changed a line.

An older Corvi kept a **Global** folder of files beside the config file (`actions/`, `harnesses/`,
`subagents/`, `workflow-steps/`, `workflow-templates/`). Corvi no longer reads or converts them, and
says so when it starts and finds one. To convert them, start Corvi once at commit `7583bd51`: it
copies your files into each workspace and gives them their typed names. Then start this version.

## Scripts and prompts

A **script** is a shell command Corvi runs (`<name>.script.md`); a **prompt** is text Corvi sends to
an agent (`<name>.prompt.md`). Each is one file: YAML frontmatter for where it goes and the body for
the command or the text. The extension says which it is. The change's **Actions** menu lists them; `corvi script list|run` and
`corvi prompt list|run` (and the agent tools `script` and `prompt`) do the same, in a project's terminal for the project.

A project has the scripts and prompts of its own folder and of its workspace. `usableIn` lists where a file can be used: in
changes, in projects themselves, or in both. The `workflow` prompt is never offered in a project, which has no workflow. A script of a project runs in
the project's folder.

A script's fields:

| Field | What it says |
| --- | --- |
| `label` | how the menu names it (required) |
| `target` | `active` (the shell you are on; the default) or `new` (a window of its own) |
| `usableIn` | a list of where it can be used: `[change]`, `[project]` or `[change, project]`. Both when absent |
| `notify` | `true`, `false` (the default) or `on-failure` |
| `keepOpen` | keep its window when the command ends |
| `onCreate` | also run it when a change gets a fresh worktree (`target: new` only) |
| `enabled` | `false` turns it off |

A prompt's fields:

| Field | What it says |
| --- | --- |
| `label` | how the menu names it (required) |
| `target` | `active` (the agent you are on; the default), `agent` (the window an agent runs in) or `new` |
| `start` | what a started window runs. For `new` without it, your default agent opens and begins with the text; for `agent` it is the fallback when none is running |
| `submit` | press Enter after pasting; without it the text waits in the agent's editor. An agent that begins with the text does not wait |
| `usableIn` | a list of where it can be used: `[change]`, `[project]` or `[change, project]`. Both when absent |
| `enabled` | `false` turns it off |

To run a prompt, a script or a workflow at set times, make a [schedule](interface.md#schedules) for it. The fields `cron`,
`cronRunner` and `waitForSlot` of an earlier Corvi do nothing any more, and are marked as such.

A script for the window you are on runs only in a plain shell, and a prompt for it only into an
agent: elsewhere it is faint in the menu, where it says why when you pick it, and the CLI's run is refused.

Corvi ships five prompts. `brief` (**Send PLAN.md instructions**) asks an agent to work the plan out with you before it builds anything. `workflow`
(**Follow the workflow**) is the prompt the workflow step button's first entry pastes, and the
first prompt of an agent a change starts on its workflow: it tells the agent to read the workflow
and its current step through Corvi's tools and go on. Sent from the menu (or `corvi prompt run`) on
a change with no workflow, it is refused: attach one on the **Workflow** tab first. `orchestrator` (**Pick up feedback as
orchestrator**) is offered in projects, and opens a new agent there. It is what **Start** on the project's **Feedback** view sends
too, and a [schedule](interface.md#schedules) can start it.

`improve-development` (**Improve development speed and quality**) is offered in projects too, and is made to be
[scheduled](interface.md#schedules), for instance once a week. Its agent looks in the [insights](interface.md#insights), the histories of
workflows and the transcripts of the project's changes for what makes the work slow, error-prone or complicated. It chooses five improvements at most, and
makes a change with an agent of its own for each, no more at once than there are free slots. Where one has a real trade-off, the agent of that
change asks you before it builds anything. What it found and did goes in `improvements.md` in the project's folder, and the next run
looks there whether it helped.

`benchmark` (**Compare approaches with a benchmark**) is offered in projects as well. Its agent finds out which of two ways of working is the better one, such as two
models, two efforts or two workflows. It has both do the same few tasks again, which are finished changes of the project, from the commit that each started
at. Those [trials](changes.md#trials) cost what such work costs: it says how much that is, and waits for your answer before it starts any. It then scores
what came out, and writes the result in `benchmarks/` in the project's folder. It changes no workflow or profile by itself.

The body is filled with the change's facts when it runs: `{id}`, `{title}`, `{branch}`, `{plan}`
(the plan file's path), `{state}`, `{dir}` (the change's directory), `{repos}` (the names of its
checkouts) and `{checkout}`: for a repository's own script or prompt the directory of the checkout
it came from, and the change's directory for any other. A script gets them shell-quoted.

| Placeholder | What it is; empty for a change without a project |
| --- | --- |
| `{project_id}`, `{project_title}` | the project's id and title |
| `{project_dir}` | the project's folder, the one with `PROJECT.md` |
| `{project_repos}` | the folder of each of its repositories, or its address when it is not on this computer, with commas between them |

In a project's own terminals the placeholders of a change are all empty. Give a script that must not run there `usableIn: [change]`.

A script into a new window closes its window when it ends, unless a field says otherwise:

| Fields | Window | You are told |
| --- | --- | --- |
| `keepOpen: true` | stays | no |
| `notify: true` | stays | when it ends |
| `notify: true`, `keepOpen: false` | closes on success, stays on failure | when it ends |
| `notify: on-failure` | closes on success, stays on failure | only when it fails |

A script that a [workflow step](changes.md#steps-that-corvi-does) runs closes its window on success and keeps it on failure, when none of
these fields say otherwise.

With `onCreate: true` (and `target: new`) Corvi also runs the script by itself to set up new worktrees:
when a change is created, gets a repository, is reopened, or a checkout's **Create worktree** retry makes
one. It runs once for the worktrees made then, from the change's directory, in a window of its own, so
the change does not wait for it, but an agent started with the change does
([worktrees](changes.md#what-a-new-worktree-inherits)). A repository's own script runs only for a new worktree of that
repository, and reaches it with `{checkout}` (`cd {checkout} && …`).

- A checkout used in place, or a worktree that was already there, is not set up: run the script from the
  menu.
- A checkout that fails does not hold back the others.
- A project's own script runs here only once you [approved](interface.md#approval) it.
- A script that is turned off does not run. One that cannot
  start is reported with the change's other setup problems.

The same path in a more specific place hides the others: a checkout's `.corvi/scripts/test.script.md` replaces the
`scripts/test.script.md` of the project and of the workspace. Files at different paths are different files, and a script and a prompt never
hide each other. `corvi script files` and `corvi prompt files` show each file as written.

Scripts and prompts are not handed to a harness as slash commands.

A checkout whose `.corvi/` still has an `actions/` folder, from before scripts and prompts were separate,
keeps working; **Move them**, in the change's Files tab, splits it, as a change to commit.

### Turning a file off

Every script, prompt, query script, workflow step, workflow template, harness profile and subagent profile has an
`enabled` field, `true` when absent. **Turn off** and **Turn on**, in a file's right-click menu in
**Files**, write `enabled: false` into the file or take it out, and change nothing
else. A file that is off stays in the tree, dimmed, so it can be turned on again; elsewhere it is
not offered:

| Kind | Turned off |
| --- | --- |
| Script or prompt | not in the change's menu or `corvi script list` / `corvi prompt list`; running it is refused |
| Query script | not on the Insights tab |
| Workflow step | not in **+ Add step** or `corvi workflow library`; `workflow add` is refused, and workflows that already copied it are unaffected |
| Workflow template | not offered to attach, or as a block; attaching it by name is refused |
| Harness profile | not in the selectors, unless it is the one already selected; it still works as another profile's base |
| Subagent profile | not offered to create or in `corvi subagent profile list`; `subagent create` is refused |

A file that is off still hides the one at the same path in a less specific place: the change then has neither. To stop
offering a harness at all, turn it off in Settings › Harnesses.

## Query scripts

A **query script** (`<name>.query.md`) makes a graph on the [**Insights**](interface.md#insights) tab of a project. It reads
what Corvi measured and prints what the graph shows:

```markdown
---
label: Failed commands
input: command
since: 14d
show: bar
unit: count
needs: [jq]
---
jq -cs 'map(select(.outcome == "failed")) | group_by(.at[:10])[] | {x: .[0].at[:10], value: length}'
```

| Field | What it is |
| --- | --- |
| `label` | The title over the graph. Required |
| `input` | The records it reads: `command` (a line that an agent ran), `ci-run`, `ci-job`, `pull-request` (one that was merged), `model-call` (an answer of a model to an agent) or `workflow-step` (a time that a change was at a step of its workflow). Required |
| `since` | Of how many days, such as `90d`; `30d` without it, `400d` at most |
| `show` | `line`, `bar` or `table` |
| `unit` | `seconds`, `count` or `percent` (`12.5` is 12.5%) |
| `needs` | The programs it runs. The page names those that this computer does not have, instead of running it |
| `enabled` | `false` takes it off the tab |

The script is run by `sh`, or by the program that its first line names (`#!/usr/bin/env python3`), in the project's folder and with the
[environment](#settings-and-levels) of its workspace. It has 30 seconds. On its input is one JSON object on each line: the records of this project, and of no
other.

| Field | What it is |
| --- | --- |
| `id`, `kind`, `at` | `at` is when it began, in UTC (`2026-12-30T09:15:00Z`) |
| `duration` | Seconds; not there when it is not known |
| `outcome` | `ok`, `failed`, `stopped` or `not-started`; not there when it is not known. A `ci-job` is `not-started` when it never got a runner, and so is a `ci-run` in which nothing else went wrong. A step is `stopped` when the change went to another one without finishing it, or was completed during it |
| `workspace`, `project`, `change`, `repository` | What is known of them |
| `source` | `agent`, `session` and `call`, or the `url` of a run |
| `commands` | Of a `command`: the names of what ran in the line. Empty when Corvi could not take it apart |
| `background`, `loop`, `mayIncludeWaiting` | Of a `command`: `true`, or not there |
| `workflow`, `branch`, `event`, `attempt` | Of a `ci-run` and a `ci-job` |
| `number`, `branch`, `added`, `removed`, `files`, `commits` | Of a `pull-request`: its number and branch, the lines that it added and removed, and how many files and commits it has. Its `at` is when it was merged |
| `job`, `queued`, `steps` | Of a `ci-job`: its name, the seconds that it waited for a runner, and the `name`, `duration` and `outcome` of each step |
| `model`, `tokens` | Of a `model-call`: `tokens` has `input`, `output`, `cacheRead` and `cacheWrite`, each only when the agent's program says it. `input` is without the two of the cache |
| `subagent` | Of a `model-call` for a subagent: the key of its profile, such as `workspace:reviewer`, or `claude` for one that Claude Code started by itself. When its profile could not be read, it is the name of its folder. Not there for the change's own agent |
| `workflow` | Of a `model-call` and a `workflow-step`: what the change's workflow is called |
| `step`, `label`, `result` | Of a `workflow-step`: its id, its name, and the outcome it was finished with, such as `changes-requested` |
| `waited` | Of a `workflow-step`: the seconds of `duration` that are known to be waiting for you; not there when nothing is known |

It prints one JSON object on each line:

| Field | What it is |
| --- | --- |
| `x` | A day, a time or a name. Required |
| `value` | A number, or `null` for a gap in a line. Required |
| `series` | The name of the line or the bars, when there are more: eight at most in a graph |
| any other | Shown beside the value, and in the table |

At most 5,000 results are read. A script runs again when there are other records, when you changed it and on another day, and
no more than once a minute.

- It counts in a workspace, for each of its projects, and in a project. In a repository it does nothing, and is marked: each
  change could have another version.
- It runs only once you [approved](interface.md#graphs-of-your-own) it, as you, on this computer.
- Corvi ships **How long commands take** (`time-per-command`), **How long the CI takes** (`ci-duration`), **Tokens per change**
  (`tokens-per-change`), **Review rounds per change** (`review-rounds`) and **Time per workflow step** (`time-per-step`), which need
  [`jq`](https://jqlang.org). A workspace that was there before them has none: [copy them](#the-examples).

## Workflow templates and workflow steps

A change's [workflow](changes.md#workflows) is copied from a **workflow template**, a YAML file of
steps and the edges between them. **Workflow steps** to add to one are Markdown files with
YAML frontmatter (`label`, `kind: agent|user`, `prompt`, `script`, `action`, `halt`, `color`, `fromAny`, `outcomes`, `enabled`) and the step's instructions as the
body. With `kind: user` only the user finishes it. Instead of instructions a step can name one thing that it does:

| Field | What the step does |
| --- | --- |
| `prompt: <name>` | Has the text of that [prompt](#scripts-and-prompts) as its instructions |
| `script: <name>` | Corvi runs that [script](#scripts-and-prompts), as `corvi script run` does |
| `action: start-ticket` | Corvi moves the change's ticket to its start status, once |

Corvi does the last two [itself](changes.md#steps-that-corvi-does). Such a step lists no outcomes: they are `ok` and `failed`, and an edge without an
`outcome` takes only `ok`. For any other, `outcomes` (`[approved, changes-requested]`;
optional) are the results the step can finish with: the instructions say when to pick which, and
each workflow says where they lead.

`color` is `teal`, `blue`, `purple`, `red`, `yellow` or `green`: the colour of a change's label while it is at the step, and of the step in the
drawing. Without it the step is grey. With `fromAny: true` the workflow can go to the step
[from every other](changes.md#a-step-that-every-step-can-go-to), without an edge to it; without an edge out of it, it goes back.

Placeholders such as `{plan}` and `{id}` in instructions are filled when the agent reads them.

A template's step usually points to a workflow step file rather than copying it:
`{ id: review, step: agent-review, position: { x: 0, y: 320 } }` is the step file `agent-review`,
under the template's own id `review`. Such a step takes nothing else from the template — its
label, action, color, halt, outcomes and instructions are the file's, as the most specific scope has it — so
editing the step file changes every template that points to it. A step written out in full
(`label`, `instructions` or a `prompt`, … with no `step`) is the template's own. A template whose step
file or prompt is missing is not offered to changes; attaching it by name, and its editor, say which file.

An edge says where one of its step's outcomes leads: `{ from: review, to: implement, outcome:
changes-requested }`. Without `to` it ends the workflow. Several outcomes can lead to the same step or
to the end, and a single edge without an `outcome` takes all of them. An outcome no edge takes is a
warning, and the step cannot be finished with it. An edge that names an outcome its step does not list
makes the template unusable until one of the two is changed, so renaming an outcome in a step file
means renaming it in the templates that connect it. A step that lists no `outcomes` has the ones its
edges name; without any edge, finishing it finishes the workflow.

A template can also contain another template, as one **block**, so workflows that share steps share
them in one place:

```yaml
label: Feature and complete
start: feature
steps:
  - { id: feature, workflow: feature, position: { x: 0, y: 0 } }
  - { id: complete, step: complete-change, position: { x: 0, y: 160 } }
edges:
  - { from: feature, to: complete }
```

An edge to a block goes to the inner workflow's start. A block's outcomes are the ones the inner
workflow ends with, and its edges take them as a step's do; without any edge, the whole workflow ends
there. An inner workflow that can end without an outcome leaves the block by one edge without one.
A block takes only its `id` and `position` from the template. The inner template's `instructions`
apply to the block's steps, and its `questions` and `subagents` are ignored: the template a change
attaches says where questions go and where work is delegated. Blocks can contain blocks, but a
template cannot contain itself. The inner template is found as a step file is, the most specific scope first, and a template whose inner one is
missing or cannot be used is not offered either.

On the graph editor:

- A step that points to a file is read-only, with **Edit step file** and **Make a copy**, which writes it
  out in this template. A step written out is tagged **copy**; **Save to the workflow steps…** writes the step file
  and points to it.
- Under **Whole workflows** in **+ Add step** are the other templates, to add as a block. **Open template** opens
  the inner one, and **Write out here** replaces the block with its steps.
- To turn steps into a block, select them in a workspace template (Ctrl-, ⌘- or Shift-click, or a box
  drawn with Shift held) and choose **Make a template of these steps…**. The connections into them must
  all lead to one step, and each outcome out of them must lead one way; otherwise it is refused with why.
  **Delete** removes all the chosen steps, after asking once.

Attaching a template copies every step into the change's workflow, so editing the change's workflow, or
a step file later, never changes the other. The copy remembers its step file or block (block steps get
ids such as `feature.plan`). Saving the workflow as a template points to that file or block again while
it still matches and the template's place can see it; otherwise the steps are written out in full.

Both are [configuration files](#the-configuration-files) (`.workflow.yaml` and
`.step.md`). A template's `step:` and `workflow:` name a file by its name, its path or its key, and
a name is looked for in the template's own place first: the checkout's, then the workspace's. A template
opens on the same graph editor as a change's Workflow tab. `corvi setup workflow-templates list`
and `corvi setup workflow-steps list` show the files as written, with their problems.

`defaultWorkflow` (**Ideation** in the settings of all workspaces, of one, or on a project's own **Settings**) names the template a new change
starts on, by name (`feature`) or key (`workspace:team/daily`). It is empty by
default: a change starts
without a workflow until you choose one.

The [pickup of feedback](interface.md#automated-pickup-and-the-orchestrator) has three settings
(**Ideation** in the settings of all workspaces or of one). A workspace's projects share them:

- `orchestratorMaxActive`: how many changes of its workspace may have an agent working at the same
  time: the ones a project's agent started, and the ones whose agent you started yourself. A whole number, 1 or
  more, 3 by default.
- `orchestratorMaxOpen`: how many of the changes the projects' agents started from feedback may be open at once, working or waiting
  for you. A change frees its place when it is completed, cancelled or made inactive. A whole number, 1 or more; no
  limit by default.
- `orchestratorCooldownSeconds`: how long a change keeps its slot after its agent stops working, so
  an answer you type straight away does not let another change start in between. A whole number, 0
  or more (0 frees the slot at once), 60 by default.

## Harnesses and harness profiles

A **harness** is the program a pane runs: `pi`, `opencode`, `claude` (Claude Code) or `antigravity` (the Antigravity
CLI, `agy`). A **harness profile** is a named
environment for one of them: the model and thinking effort, the extra models, the instructions,
and which extensions, skills, packages and MCP servers a pane starts with. One `.harness.md` file
per harness profile, a [configuration file](#the-configuration-files).

A harness needs no profile: wherever one is chosen, each harness itself is a choice too, as you have it on your
computer. Its key is `harness:` and its id (`harness:pi`, `harness:claude`).

`enabled: false` takes a profile out of the selectors without deleting it
([turning a file off](#turning-a-file-off)); it is not inherited.
`harness:` names the program, `pi` when a file says neither; `basedOnHarnessProfile:` names the profile a file is
layered on, by name (`pi-bare`), path or key (`workspace:pi-bare`). One field, one meaning: `harness:` never names
a profile, and `basedOnHarnessProfile:` never a harness. A file inherits the program of the one it is based on, and
one that switches it is an error. A file's name means nothing by itself: `claude.harness.md` is a profile like any
other. A `harness:` that names no harness Corvi has is an error naming it, usually a profile's
id written where `basedOnHarnessProfile:` belongs.

Scalars are the child's when set and inherited otherwise; a section `mode: all|none` replaces the
section while `include`/`exclude` add to its parent's lists. The skills section has four modes
([skills](#which-skills-a-pane-gets)). `instructions` replaces the base
`AGENTS.md`; `enabledModels` is the model cycle. Everything else in the base agent directory —
credentials, models, trust, sessions, packages, themes, prompts, keybindings, `SYSTEM.md`,
`APPEND_SYSTEM.md` and `bin/` — is shared into every generated environment. Your own optional
files (`models.json`, keybindings, `SYSTEM.md`, `APPEND_SYSTEM.md`) are linked only when the base
has them. The files Pi writes itself (`auth.json`, `mcp-auth.json`, `models-store.json`,
`trust.json`) are linked even before the base has them, so a first `/login` in a pane lands in the
base agent directory and every profile, change and plain `pi` shares it. `AGENTS.override.md` is linked only while the profile sets no
instructions: it replaces the base `AGENTS.md`, so inheriting it would otherwise defeat an explicit
`instructions:`. Corvi adds its own Pi extension unless a profile excludes `corvi`. That extension
registers Corvi's tools (see [agent tools](install.md#agent-tools)), which run through pi's
`builtin:mcp`: an exclusion of `builtin:mcp` is overridden in a Corvi pane, with a warning.

A section covers only its own kind. `skills: { mode: none }` drops skills, but the base `AGENTS.md`
and the base MCP servers still come along: a tool whose install wrote a section into
`~/.pi/agent/AGENTS.md` or a server into `~/.pi/agent/mcp.json` reaches the profile through those.
A profile that should leave them out says so with `instructions:` (an empty string clears them)
and `mcp: { mode: none }`.

Every Corvi pane gets a generated agent directory (`PI_CODING_AGENT_DIR`), regenerated on launch
and when a profile file is saved. The resolved view beside or under the editor shows the chain, every
item's effective state and origin, and any warnings; the same plan writes the directory the pane
starts with.

Only pi generates an environment from a profile. The others keep everything from their own
configuration (`~/.claude`, `~/.gemini`, opencode's) and take these fields; any other is shown as a
warning and not passed, except the [skills section](#which-skills-a-pane-gets).

| Harness | Fields |
| --- | --- |
| `opencode` | `model`, as `provider/model` or `provider/model#variant`. The provider is required: without one the session runs on opencode's default |
| `claude`, `antigravity` | `model`, and `effort` (`low`, `medium`, `high`, `xhigh`, `max`) |

**Settings → Workspace → Harness profile defaults** chooses the shell-pane and subagent defaults
for all workspaces or for one. A project overrides them on its **Settings**, and a change
overrides them all from **Actions → Harness profiles…**. A repository profile reaches a change through its checkout: a fresh worktree carries only files
committed (tracked) in the source repository, while an in-place checkout also offers an untracked
file there, because launch discovery reads that same directory.

**Settings → Workspace → Harnesses** lists every harness with whether its program is installed —
on the `PATH` Corvi's panes get, looked up each time the page is opened — and turns each one on or
off, for all workspaces or for one (`disabledHarnesses`). A harness that is off or not installed is
not offered: its profiles leave the selectors (one already selected stays, marked with why its
harness cannot run, so it can be changed), and starting a window, a subagent or a project's agent on a
harness that is off is refused, naming this setting. A shell pane always opens.

When nothing names a profile, a pane runs the default harness, `pi`, as it is. If that harness
is off or not installed, the first harness in Corvi's order that can run takes its place, and the
Harnesses section and `corvi harness list` say so. A default profile you chose yourself is never
replaced: if its harness cannot run, it is marked where it is chosen.

The `corvi harness` command reads the same: `list` names the harnesses this server has, with
the key each is chosen by and why one cannot run here, and `profile list` and `profile show <key>`
the profiles behind them (a profile whose harness cannot run says why).

## Design principles and decisions

A **design principle** (`*.principle.md`) is something a project values; a **design decision**
(`*.decision.md`) is a choice that follows from principles or other decisions. Together they are a
tree of reasons, kept as plain files so agents read them as easily as people do:

```markdown
---
summary: Side effects live in Effect layers; pure logic stays plain functions.
from:
  - id: local-reasoning
    because: If imports or helpers hide I/O, you cannot tell what a call does from its signature.
context: >
  A multi-package TypeScript app where test isolation and resource cleanup matter.
---

## Trade-off

More ceremony up front, in exchange for never guessing where I/O happens.
```

- `summary` (required): one sentence.
- `from` (a decision's, required): what it follows from — each entry names a principle or a
  decision (`id`: a name, a path or a prefixed key, as any reference) and says why (`because`,
  never empty). The first is its place in the tree.
- `context`: what is true now that led here. When that stops being true, the decision is worth
  rethinking. Leave it out when the choice follows from its parents alone.
- `priority` (a principle's): where principles trade off, the lower number wins.
- `reviewed`: when `context` was last checked against how things are (`YYYY-MM-DD`). A node with a
  context never reviewed, or not for a year, is marked (a warning, never an error): does its
  context still hold? **It still holds: reviewed today** on the card sets it.
- The body: a short trade-off, and links to the guides and code that carry it out.

A workspace's principles and decisions live anywhere in its folder; a repository's live under its
`docs/` (nothing else in `docs/` is configuration), and are edited in a change's Files tab. A
repository's decision may follow from a workspace's principle, but is marked: others working on the
repository do not have it.

Either opens beside a tree of every principle and decision the file sees, each decision under the first
thing it follows from, with everything it follows from under its name. Drag the edge between the tree
and the editor to size them; the button beside the filter hides the tree. The card edits the fields;
**Add child decision…** makes a decision that follows from the open one. A `from` that names nothing or
several, a missing reason, and a cycle are marked on the file.

A repository can check its tree and write a one-line-per-node map of it for agents to read first:
Corvi's own does this with `bun run principles` (`docs/principles/README.md`), which also notes the
nodes due a review. The Plan step that Corvi ships asks the agent to name, in its approach, the principles
and decisions each choice follows from, in a repository that has such a map.

## Skills

A **skill** is a folder with a `SKILL.md` in it, in the [Agent Skills](https://agentskills.io)
format: instructions an agent loads when the task calls for them, and any files they use beside
them. `SKILL.md` starts with frontmatter naming the skill and saying when to use it:

```markdown
---
name: release-notes
description: Write release notes from the merged pull requests. Use when asked for release notes.
---

Read the pull requests merged since the last tag, …
```

`name` is the folder's name: lowercase letters, digits and single hyphens, at most 64 characters.
`description` is required, at most 1024 characters. A skill that breaks either is marked in the
tree with why, and no pane gets it. Renaming a skill's folder in the tree rewrites its `name`.

A workspace's skills are in its configuration folder, in any folder you like
(`skills/release-notes/`, `team/review/`), and a project's in its own; a repository's are in its checkout's `.corvi/`, edited in
the change's **Files** tab. The other files in a skill's folder are the skill's own, not configuration (a `.prompt.md` there is not a prompt). **New → skill**
in a folder's menu makes a folder of the name you type with a starting `SKILL.md`.

Two skills of one name in one place are both marked, and neither is given to a pane. A repository's
skill hides the project's and the workspace's of the same name, and a project's the workspace's; what is hidden is
marked so. A repository's skill
reaches only the changes that have that repository's checkout, and a project's its own panes and its changes. The panes
of a project get its skills and the workspace's.

### Importing skills

**Import skills…**, in a folder's menu in a workspace (or in a checkout's `.corvi/` or a project's folder), copies skills you already have into it. It lists, by the folder they are in, the skills each
program keeps on the machine that serves the workspace — `~/.claude/skills` (or
`$CLAUDE_CONFIG_DIR/skills`), pi's `~/.pi/agent/skills` and `~/.agents/skills` — and those in a
repository's `.claude/skills`: for a workspace, the repositories its changes use; in the Files tab,
the change's checkouts. A name the folder has already is shown and not offered. The ones you pick
are copied, and an update to the original does not reach the copy.

### Which skills a pane gets

A pane's harness profile chooses, in its `skills` section, between the program's **own** skills
(the ones it finds itself: `~/.claude/skills`, pi's skill folders, opencode's) and **Corvi's** (the
workspace's, the project's and the change's repositories'):

| `skills.mode` | The program's own | Corvi's |
| --- | --- | --- |
| `all` (the default) | on | on |
| `harness` | on | off |
| `corvi` | off | on |
| `none` | off | off |

`include` adds a skill back from a side that is off, by its name or its folder's path (absolute,
`~/…`, or relative to the profile's own folder: `./skills/review`); `exclude` takes one out of a
side that is on, and wins over `include`. The other sections keep `all` and
`none`.

Corvi's skills reach a pane as a folder of links to them, made when the pane starts and named in
its `CORVI_SKILLS_DIR`; an edit to a skill reaches a running pane at once, and a skill added reaches
the panes started after it. Each harness reads it its own way:

| Harness | Corvi's skills | Its own skills off |
| --- | --- | --- |
| pi | listed in the generated agent directory's settings | yes |
| Claude Code | a plugin, `corvi-skills`, in `CLAUDE_CODE_PLUGIN_DIRS`: its skills show as `corvi-skills:<name>` | no: a warning, and they stay on |
| opencode | a skill path in the pane's `OPENCODE_CONFIG_CONTENT` | yes, by its skill permission |
| antigravity | not given | no: the section is a warning |

The folder is the pane's, not only its first program's: a `claude`, `pi` or `opencode` you start
by hand in a shell pane gets the same skills, chosen by the pane's profile. **Settings → Workspace →
Harnesses** says which harness keeps its own skills on, and which gets none of Corvi's. A profile
that asks for what its harness cannot do is marked with a warning in the tree and in its editor.

## Subagent profiles

A subagent profile is a template for a visible, persistent agent session inside a change: the
harness profile it is based on, the model and thinking effort, and the initial prompt. Profiles
are `.subagent.md` files, [configuration](#the-configuration-files) too. Only a change has subagents, so a project's
profiles are for its changes.

The profile Corvi ships (`reviewer`) is turned off: no agent runs a workspace's copy until you turn it on.
`corvi subagent profile list` answers with the keys `corvi subagent create` accepts.

The frontmatter names `label` and, optionally, `basedOnHarnessProfile` (the profile the subagent
runs in, by name, path or key) and `harness` (the program, which must agree with that profile). Absent
means the change's subagent selector, then the project's default, then the settings default, then `harness:pi`; a profile that
asks for `harness: opencode` while the default runs `pi` gets `harness:opencode` instead of an
error. `model` and `effort` are passed to the resolved profile and are checked loosely, because a
model catalog changes with the harness. The rest of a profile's harness fields overlay the profile
it is based on. `enabled: false`
[turns it off](#turning-a-file-off). The body is the initial prompt; `create` sends it rendered, with the same
facts as a prompt (`{id}`, `{title}`, `{branch}`, `{plan}`, `{state}`, `{dir}`, `{repos}` and those of the project) plus
`{prompt}`, which the delegating task text fills in — or, without it, the task is appended as a
final `## Task` section. An absent or empty task fills `{prompt}` with "Please await your initial
instructions." (a body-less profile sends that text alone). A file that does not parse is marked
with its reasons.

A created subagent pins the harness profile only when someone chose one — the profile's own base
or the change's selector. A default resolved from Settings is not pinned, so a later change there
reaches the subagent on its next start; the program is always pinned, because it decides the
command. **Continue** and the card's other actions reuse that choice, and the card says which
profile runs and why: an unpinned subagent names the profile its next start runs in, as
`corvi subagent show` does.

## Locations and worktrees

`changesRoot` and `archiveRoot` may be set per workspace: a change is created in its workspace's
roots, and completing it moves the record to that workspace's archive root. A change id is
unique across every root; lookup and listing search all of them, so a change made before a root
was overridden stays where it is and keeps working.

## Saving settings

Saving applies settings without an application restart and clears affected cached answers. An
edit of `config.json` made outside Corvi is applied the same way, within a few seconds of the
save; a file that cannot be read as a config file (a half-finished edit) is not applied, the
server's log says so once, and what runs stays as it was until the file is fixed. Empty
fields mean unset and show the applicable value as a placeholder — inside a workspace, the
value it would inherit. Fields controlled by an environment variable are locked and name
that variable. Beside a value that is **set here** is a button that drops it and inherits
again. Each save keeps the file it replaces as `config.json.bak` beside it — one generation,
owner-only — so a save that went wrong is a copy away from undone. It has no secrets in it
([credentials](#credentials)), so undoing a save does not bring back a token that the save cleared.

When a new version stores something differently, Corvi converts what is on disk once, as it starts,
and lists what it has done under `migrations` in the config file. What could not be converted stays
where it was, and the server's log names it; a conversion that failed is tried again at the next
start, and is on the **Events** page.

Leaving the settings page with unsaved edits asks first: **Save and leave**, **Discard and leave**, or
**Stay**. Closing Corvi and **Restart now** ask the same, and they also ask when you began an idea, feedback or a
comment and did not send it: then you **Stay**, or **Leave without it**.

The server validates paths, workspace names/IDs, environment names, and worktree-copy names at
both levels. Relative location paths and entries such as `../.ssh` in `worktreeCopy` are refused.
Saving preserves unrecognized file keys rather than discarding content from another version.

## Credentials

GitHub and Azure DevOps use your CLI credentials (`gh auth login`, `az login`). Jira uses its
configured email and API token over HTTP basic authentication.

Corvi keeps two kinds of secret: a Jira token, and the device token of each remote workspace. They are in
`secrets.json`, beside `config.json`, so that looking at a setting, or handing the config file to an agent,
shows none. It is saved with owner-only permissions (`0600`), and a client only ever receives a mask. Never
share it, or an unredacted log, as a bug report.

```json
{
  "extensionSettings": { "jira": { "token": "…" } },
  "workspaces": {
    "acme": { "extensionSettings": { "jira": { "token": "…" } } },
    "remote-acme": {
      "remote": { "url": "https://other-machine.tailnet.ts.net", "workspace": "acme", "token": "…" }
    }
  }
}
```

- An edit of `secrets.json` by hand is applied like one of `config.json`. A secret that you type into
  `config.json` itself works too, and moves to `secrets.json` the next time the settings are saved.
- When `secrets.json` cannot be read, or has anything in it that is not in its place above, Corvi starts without
  the secrets and refuses to save settings until the file is corrected or removed.
- Any program that runs as you can read the file. To keep a Jira token out of Corvi's files, use `tokenEnv`.
- A Jira `token` in settings takes precedence over the variable named by `tokenEnv` (default
  `JIRA_API_TOKEN`). Leaving the mask unchanged keeps it; clearing the field returns to the variable.
- A device token is kept only while `remote.url` and `remote.workspace` are unchanged. Changing either, on
  the settings page or by hand, drops it, and the workspace has to be paired again.

The root `extensionSettings.jira` is the default site. Workspace settings override it field by
field: `server`, `email`, `project`, `board`, `token`, and `tokenEnv`. A workspace with its own
`tokenEnv` uses that variable instead of inheriting the default site's stored token. The board is
automatically selected for a project with one board — the board located in the project, or failing
that, the one whose filter names it; otherwise Corvi asks you to choose.

Azure DevOps settings likewise support a workspace-specific organization/project. Empty values
can fall back to `az devops configure`.

## Workspaces

A workspace is a configured context such as a client or personal projects: an identity (`id`,
`name`) and `settings` of its own over those for all workspaces. They are on the page of the workspace, under **Settings**.

A workspace is also **local or remote**. A remote workspace is a normal entry beside the local
ones, but it names a workspace on another server and carries no settings of its own:

```json
{
  "id": "remote-acme",
  "name": "Acme (other machine)",
  "remote": { "url": "https://other-machine.tailnet.ts.net", "workspace": "acme" }
}
```

Its device token is in `secrets.json` ([credentials](#credentials)).

The local `id` is the workspace's identity in this client; `remote.workspace` is the id of the
workspace on the **remote** server, and `remote.url` is that server's published base URL (see
[local and remote access](#local-and-remote-access)). `remote` and `settings` are mutually
exclusive: a remote workspace's settings live on the server that hosts it, so Corvi refuses a save
that carries both. It is in the column like any other workspace: its projects and changes are read
through the local server's gateway and shown beside the local ones.
The settings page's editor adds, pairs, edits and removes one; see
[remote access](install.md#remote-access).

One caveat for a remote server with several workspaces: a change read from it records the id this
client knows it by, and some change-page calls — the extension issue pickers, the notes card, the
choice of a repository — send that as `?workspace=`. The remote resolves an id it does not know to its
first workspace, so those particular calls may read the wrong one; a remote server that hosts a
single workspace (the common case) is unaffected.

### Remote workspaces that are unavailable

An unreachable remote workspace stays in the column, grey and marked **unavailable**, and its last
successfully read data stays readable, marked stale and read-only. A banner names it and the reason,
with **Retry now** (check this workspace immediately) and **Local settings** (which reaches no remote).

Nothing is sent to the remote meanwhile, and nothing is queued or replayed when it returns:

- Editors hold their text without saving it, and the step and action menus are disabled.
- A terminal disconnects instead of taking input for a shell it cannot reach.
- A save that was never sent is reported as unsent. A write that may have reached the remote is
  reported as an unknown outcome: check before repeating it.

Corvi keeps checking, and when the workspace answers the data is re-read in place. A draft is saved when
you go on editing or save it yourself. Local work is not affected.

Changing a workspace's `url`, `workspace` or token starts over: cached data, reads and unsaved writes for
the old target are dropped rather than sent to the new one.

#### What the reason means

The banner's sentence is the diagnosis, and which sentence it is tells you where to look. The health
check opens `<remote.url>/api/events` with the workspace's token. You can run the same check from any machine on the tailnet; without a token, `401` is the good
answer:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://other-machine.tailnet.ts.net/api/events
```

| What it says, or what `curl` answers | What happened | Where to look |
| --- | --- | --- |
| `the remote's address did not resolve` | The tailnet has never heard of that name: a wrong `remote.url`, or this machine is not using MagicDNS. | The url, and `tailscale status` on both machines. |
| `the remote refused the connection; nothing is serving at its address` (curl: refuses, `000`) | The machine is on the tailnet and answered, but nothing is published on 443 there — its `tailscale serve` mapping is gone. | On the remote: **Settings → Remote → Publish to Tailscale**, or `tailscale serve status` and `tailscale serve --bg <port>`; see [remote access](install.md#remote-access). |
| `the remote did not answer within the health check bound` (curl: hangs) | Silence: the machine is off, asleep, or off the tailnet. | The machine itself; `tailscale status` says whether it is online. |
| `the remote event stream answered 502` (curl: `502`) | 443 is published and serving, but the Corvi server behind it is not listening — the app is not running there, or remote access is off. | Start Corvi on the remote; its Settings → Remote shows whether the listener bound. |
| `the remote refused this device token` (curl: `401`) | Something is serving. With a token, the remote does not accept it: it was revoked, or the remote was re-paired. | The remote's **Settings → Remote → Devices**, then re-pair this workspace. |
| `the remote stopped sending events` | The stream opened and then went quiet past the stall bound. | The remote's network, then the remote itself. |

A published server whose app is closed answers 502; a server nobody published refuses the connection.

With no configured workspace, Corvi supplies a default. Changes without a recorded
workspace belong to the first workspace.

`closedProjects`, beside a workspace's `settings`, has the ids of its projects that are
[closed](interface.md#open-and-close-a-project). Close and open them in Corvi: what a save of the settings says of it is not taken over.

The `extensions` list selects included features/integrations; the workspace's list overrides the
one for all workspaces. An omitted list enables all; an empty list enables none; a nonempty list is the
complete selection. Jira and GitHub issues can both be enabled for one change. The settings page
provides switches, so manual editing is optional.

`env` values are applied to the level's CLI operations, with `~` expanded for paths. This allows
separate GitHub accounts or Azure logins in simultaneous workspaces. Requests about a change use
that change's workspace; other views use the workspace of the page you are on.

## Environment overrides

An override wins at every level: the settings page shows the field locked and names the
variable. Common variables include:

| Variable | Purpose |
| --- | --- |
| `CORVI_CONFIG` | Config file path; `secrets.json` and `workspaces/` are beside it |
| `CORVI_ROOT`, `CORVI_ARCHIVE_ROOT` | Change and archive locations |
| `CORVI_PROJECTS` | Where [projects](interface.md#projects) are kept, `~/corvi/projects` unless set. Not a setting |
| `CORVI_REPOSITORIES_DIRECTORY` | Where choosing a repository starts |
| `CORVI_PORT` | The port of `corvi serve`; the app chooses its own |
| `CORVI_WORKTREE_COPY` | Worktree-copy names; empty disables copying |
| `CORVI_PARALLEL` | Maximum concurrent CLI operations, default 8. Those in one folder get at most half, so that one that hangs leaves room for the others |
| `CORVI_CLI_TIMEOUT` | CLI timeout in seconds, default 120; 0 disables |
| `CORVI_JIRA_ASSIGNEE` | Jira assignee override |
| `CORVI_JIRA_START_TRANSITION`, `CORVI_JIRA_DONE_TRANSITION` | Jira transition names |
| `CORVI_AZURE_ORG`, `CORVI_AZURE_PROJECT`, `CORVI_AZURE_RUNS` | Azure organization/project and displayed run count |

See [integrations](integrations.md) for feature-specific settings.

## Local and remote access

The server listens on localhost and acts with your filesystem and CLI credentials. Requests
identified as coming from another website are refused; requests such as local `curl` calls with
no browser-origin headers are allowed. This is not a multi-user server or a sandbox.

There are two loopback listeners, and the difference between them is trust:

- The **local listener** is the one you open on this machine. It stays tokenless — being on the
  loopback port *is* the authorization.
- The **external listener** is a second loopback port, off by default (`remoteAccess.enabled`,
  port `4110`), that `tailscale serve` publishes on the tailnet as
  `https://<machine>.<tailnet>.ts.net`. Every request to it must present a paired device token,
  as an `Authorization: Bearer` header. Only the two pairing routes
  work without one.

A paired device acts as you — full access,
the same trust the local listener already has — so pair only devices you control, and revoke one
under Settings → Remote → Devices when it is lost. See [install](install.md#remote-access) for the setup.
