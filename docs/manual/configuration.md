# Configuration

Corvi reads `~/.config/corvi/config.json`; `CORVI_CONFIG` overrides its location. The settings page
at `/settings` edits the same file. This page describes current configuration names, including
`extensions` and `extensionSettings`; it does not define an extension development interface.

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
        "workspace": "acme",
        "token": "…"
      }
    }
  ]
}
```

## Settings and scopes

The theme is not a setting in this file: it is a per-device browser preference, chosen in
**Settings → Appearance & Behavior → Appearance** (see [themes](interface.md#themes)).

Every setting exists at two scopes: at the top level of the file (the global level) and inside a
workspace's `settings`, where it overrides the global one key by key. The settings are:

- `changesRoot`: one directory per active change.
- `archiveRoot`: completed and cancelled change records/documents.
- `repositoriesDirectory`: the directory browser's starting location, defaulting to your home.
  It is not a confinement boundary: the browser can navigate to `/`.
- `worktreeCopy`: directory names to copy into new worktrees; see
  [what a new worktree inherits](changes.md#what-a-new-worktree-inherits).
- `planTemplate`: the starting text of a new idea's `PLAN.md`, seeded into the wizard's plan
  editor. Literal Markdown, nothing substituted — the scaffold you edit away. The shipped default
  is a lone `# `: a heading with no title, which the keyboard opens on. An empty value leaves new
  plans empty.
- `notificationSound`: whether a notification plays the system sound. Absent means yes. `false`
  silences every kind of event, whatever `notifications` says.
- `notifications`: how each kind of [event](interface.md#events) tells you, by its name, as in
  `{"agent.done": "toast", "change.completed": "silent"}`. A level is `off`, `toast` (a message
  inside Corvi only), `silent` (a desktop notification without sound) or `sound` (one with sound).
  Absent, `agent.input`, `agent.done` and `script.ended` are `sound` and every other kind is `off`. A
  workspace overrides the kinds it names and inherits the rest. A level Corvi does not know reads as
  not set. The names are the ones `corvi events list` prints.
- `contextMenu`: whether right-clicking shows the browser's own menu. Absent means yes. The
  terminal's own menu and a window tab's menu follow this setting too.
- `terminalLinkClick`, `pageLinkClick`: what a left click on a web link does in a terminal, and in
  Corvi's own pages: `tab` (a browser tab of the change on screen; the default), `external` (the
  system's browser) or `none`. Where no change is on screen, `tab` opens the system's browser. A
  value Corvi does not know reads as the default. See [Links](interface.md#links).
- `extensions`: which of the included integrations exist in this scope. Absent means all of
  them; an empty list means none. See [integrations](integrations.md).
- `extensionSettings`: the settings the extensions declare, under their own name.
- `env`: environment variables added to every `gh`, `az` and Jira call made in this scope.
- `disabledHarnesses`: the harnesses turned off in this scope, by id (`["antigravity"]`). A
  workspace's list replaces the global one, as `extensions` does: it can turn a harness off for
  itself, or back on. Absent means none is off. Edited under Settings → Workspace → Harnesses; see
  [harnesses and harness profiles](#harnesses-and-harness-profiles).

Top-level and machine-level — not settings, and with no workspace override — are also:

- `remoteAccess`: the external (remote-access) listener: `enabled` (off by default) and `port`
  (default `4110`). It is a second loopback listener an authenticated client on the tailnet can
  reach; see [local and remote access](#local-and-remote-access).
- `devices`: the devices paired to this machine, each with only a hash of its token. A device is
  this machine's trust, so it is not a workspace's; manage them under Settings → Remote → Devices.

One chain decides what applies to a piece of work:

1. an **environment variable** that names the setting wins at every scope (see below);
2. the **workspace's** value;
3. the **global** value;
4. the built-in **default**.

An empty or absent value means "not set" and hands the question to the next level; a set value
replaces the inherited one whole (a list is replaced, not merged). The record-shaped settings —
`extensionSettings` and `env` — resolve entry by entry: a workspace entry beats the global entry
for its key and leaves the others inherited. The exception is a secret setting (a Jira token,
say): its environment variable is a fallback rather than an override, so a stored token wins.

## The Configuration view

Scripts, prompts, workflow steps and templates, harness profiles and subagent profiles are files, and the
sidebar's **Configuration** view (`/configuration`) is a file browser over them, with the open
file's editor beside the tree. A file's extension says what it is:

| Extension | What it is |
| --- | --- |
| `.script.md` | a [script](#scripts-and-prompts): a shell command Corvi runs |
| `.prompt.md` | a [prompt](#scripts-and-prompts): text Corvi sends to an agent |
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
| Built-in | where Corvi is installed | none: the shipped files, by name, read-only |
| A workspace | `~/.config/corvi/workspaces/<id>/` | any you make |
| A repository | `<checkout>/.corvi/`, and `<checkout>/docs/` for principles and decisions | any you make |

A workspace's files can be arranged in folders of your own: `review/strict.step.md` is as much a
workflow step as one at the top. A file for every workspace is a file in each: there is no place
above them. A repository's files are the checkout's own, edited in the change's **Files** tab (the
line under the tree links the active changes' tabs); they do not appear here. A remote
workspace's folder is read through its own server, the first time it is opened. The button at the end of
the tree's address bar hides the tree to give the editor its room, and the rail it leaves shows it
again. Drag the edge between the two to size them, or focus it and use the arrow keys. Both are remembered.

A file is named three ways wherever another file or a setting points to it: by its **name**
(`strict`) when that names one file, by its **path** in its place without the extension
(`review/strict`), or by its **key**, the path with its place in front: `builtin:plan`,
`workspace:review/strict`, `repository:<repo>:review/strict`. A name that two files share is not
guessed: the file pointing to it is marked, with the candidates, until it says which.

**New** (the toolbar's template button, or a folder's right-click menu) makes a file of each type
from a starting text. Rename and move are the tree's own — the menu, `F2`, a drag, Cut and Paste —
and when files point to what moves (a template's `step:` or `workflow:`, a subagent's
`basedOnHarnessProfile:`, a workspace setting such as `defaultWorkflow`, or a change's harness
profile selections) Corvi lists them first: **Rewrite** updates them in the same move, keeping the
form each used; **Move only** leaves them pointing to the old name, marked until they are fixed.
**Copy to** another place, in a file's menu, copies it there under the same path. A file that
does not read is marked with why, as is one whose references do not resolve.

Editing one opens the file in the Markdown editor the plan uses, with the fields' documentation
beside it — each field, what it is for, and the values it takes. The panel opens and closes from
its button and stays where it was left; the field you are editing is lit. In the text, typing a
field name or a value offers completions, and a key the kind does not read, a value outside its
set or a missing required field is underlined. A workflow template opens on the graph editor
instead, with its YAML a click away.

**Form** and **Text** switch between two views of the same file: the form has one control per
field (a menu for a closed set, a box per list entry, a checkbox for `true`/`false`) and the body
below; the text is the file itself. Both edit the same draft, so switching loses nothing. The form
rewrites only the field you change — your comments, the order of the keys and any key Corvi does
not read stay as written — and choosing a field's default removes it from the file. When the
frontmatter is not valid YAML the form steps aside until it is fixed in Text. The editor opens on
the view you used last. The same editor, form and documentation serve scripts, prompts, workflow steps,
harness profiles and subagent profiles; each kind declares its fields once (its package's
`fields.ts`) and every one of these surfaces reads that declaration.

**Save** writes the file as it is, against the version it was opened at: a file changed on disk
since is not overwritten. Leaving a file with unsaved edits — another file, another page —
asks first, as the settings page does. **Cancel** drops the draft. While a save is on its way its
button reads **Saving…**; what you type meanwhile stays, unsaved.

The files Corvi ships — its prompts, workflow steps and templates, harness profiles and the
`reviewer` subagent — are the **Built-in** folder, read where they are installed: a later version's
text is the one you get. They are read-only. Opening one shows it with **Copy to** a workspace;
the copy has the same name, so it hides the built-in in that workspace and is yours to edit or turn
off (`builtin:<name>` still names the shipped one). Deleting your copy brings the built-in back.

A workspace file that hides a built-in is marked in the tree: **copy** while its text is still
the shipped one, **edited** once changed (the tooltip and its editor say `hides builtin:<name>`). Its menu has
**Compare with the built-in**, **Open the built-in**, and **Reset to built-in**, which deletes it so the built-in is
read again; a choice that stored the file's own `workspace:` key then names nothing, and the
question says so. A later version's text never reaches your copy: compare the two and take the
lines you want, or reset it to take them all. The built-in, in turn, is drawn faint where a workspace hides it, and its view
links to the file that does.

**Compare with the built-in** (also a link above the file's editor) shows your file with the
built-in's lines struck out above the ones you changed, and the unchanged stretches folded.
**Side by side** shows the two texts next to each other instead, the built-in on the left;
**Unified** goes back, and Corvi remembers which you chose. Either way you edit your file there as in
its editor. **Use the built-in's** at a difference (the arrow between the texts, side by side) puts the
built-in's lines in place of yours; nothing is written until **Save**, and **Back to the editor**
keeps the draft. The comparison is with the built-in of the Corvi that runs now: Corvi does not record which version a
copy came from, so it cannot say which of the two changed a line.

An older Corvi kept a **Global** folder of files beside the config file (`actions/`, `harnesses/`,
`subagents/`, `workflow-steps/`, `workflow-templates/`). Corvi no longer reads or converts them, and
says so when it starts and finds one. To convert them, start Corvi once at commit `7583bd51`: it
copies your files into each workspace and gives them their typed names. Then start this version.

## Scripts and prompts

A **script** is a shell command Corvi runs (`<name>.script.md`); a **prompt** is text Corvi sends to
an agent (`<name>.prompt.md`). Each is one file: YAML frontmatter for where it goes and the body for
the command or the text. The extension says which it is. They are edited in the
[Configuration view](#the-configuration-view), and the change's menu in the title row lists them —
the scripts, then the prompts — under the change's own entries; `corvi script list|run` and
`corvi prompt list|run` (and the agent tools `script` and `prompt`) do the same.

A script's fields:

| Field | What it says |
| --- | --- |
| `label` | how the menu names it (required) |
| `target` | `active` (the shell you are on; the default) or `new` (a window of its own) |
| `phases` | the change phases it is offered in; every phase when absent |
| `notify` | `true`, `false` (the default) or `on-failure` |
| `keepOpen` | keep its window when the command ends |
| `onCreate` | also run it when a change gets a fresh worktree (`target: new` only) |
| `enabled` | `false` turns it off |

A prompt's fields:

| Field | What it says |
| --- | --- |
| `label` | how the menu names it (required) |
| `target` | `active` (the agent you are on; the default), `agent` (the window an agent runs in) or `new` |
| `start` | what a started window runs: required for `new`, the fallback for `agent` with none running |
| `submit` | press Enter after pasting; without it the text waits in the agent's editor |
| `phases` | the change phases it is offered in; every phase when absent |
| `enabled` | `false` turns it off |

A script for the window you are on runs only in a plain shell, and a prompt for it only into an
agent: elsewhere the menu shows it disabled, saying why, and the CLI's run is refused. A `kind:`
line, which older files had, is ignored.

Corvi ships two prompts. `brief` (**Send PLAN.md instructions**) is offered in Ideation. `workflow`
(**Follow the workflow**) is the prompt the workflow step button's first entry pastes, and the
first prompt of an agent a change starts on its workflow: it tells the agent to read the workflow
and its current step through Corvi's tools and go on. Sent from the menu (or `corvi prompt run`) on
a change with no workflow, it is refused: attach one on the **Workflow** tab first. An agent that
reads the workflow before it is attached is told none is attached yet, to read it again in a
moment, and to ask you rather than pick a template itself.

The body is filled with the change's facts when it runs: `{id}`, `{title}`, `{branch}`, `{plan}`
(the plan file's path), `{state}`, `{dir}` (the change's directory), `{repos}` (the names of its
checkouts) and `{checkout}`: for a repository's own script or prompt the directory of the checkout
it came from, and the change's directory for any other. A script gets them shell-quoted.

A script into a new window closes its window when it ends. `keepOpen: true` keeps the window with
its output, and `notify: true` tells you when the command ends and keeps the window too. With
`notify: true` and `keepOpen: false` the window closes when the command succeeds, and you are still
told; when it fails, the window stays so you can read what went wrong. `notify: on-failure` tells
you only about a failure: a command that succeeds closes its window without a word, and one that
fails keeps it and tells you.

A script into a new window (`target: new`) can also say `onCreate: true`: Corvi then runs it by
itself, once, whenever a change gets a fresh worktree — when it is created (in the wizard or from
feedback), when a repository is added to it, when a checkout's **Create worktree** retry makes one,
and when it is reopened — to set that worktree up. It runs only when at least one new worktree was
made, and a repository's own `onCreate` script only when that repository's worktree is one of them:
a checkout used in place is yours, already set up, and a worktree that was already there is not set
up again. When one checkout fails, the worktrees made beside it are still set up, and the failed one
is when its retry makes its worktree; a workspace script runs both times. A worktree that is there
but whose checkout is reported as failed (it is on another branch, say) has no such retry: run the
script from the change's menu. It runs from the change's directory, like any script, in a window of
its own, so creating the change does not wait for it, but an agent started with the change does
([worktrees](changes.md#what-a-new-worktree-inherits)); a repository's own script reaches its
checkout with `{checkout}` (`cd {checkout} && …`), whatever the clone is called; `notify:
on-failure` tells you only when it fails, as Corvi's own setup script does (`notify: true` tells you
either way). One that is turned off, or not offered in the new change's phase, does not run, and one
that cannot start is reported with the change's other provisioning problems without undoing the
change. A checkout used in place never runs it: run it from the change's menu there.

A script's or a prompt's key is its file's ([names, paths and keys](#the-configuration-view)). The
same path in a more specific place hides the less specific one (repository, then workspace, then
built-in): a checkout's `.corvi/scripts/test.script.md` replaces the workspace's
`scripts/test.script.md`, and a workspace's `brief.prompt.md` the shipped briefing. Files at
different paths are different files, whatever their names, and a script and a prompt never hide
each other. A file that does not parse is marked with its reasons rather than hidden: the
Configuration view is where it gets fixed. `corvi script files` and `corvi prompt files` show each
file as written.

Scripts and prompts are Corvi's own: they are not handed to a harness as slash commands.

Corvi used to call both **actions**, kept in a workspace's `actions/` folder with a `kind:` field
(`command` or `prompt`). The first start of this version moves each workspace's
`actions/**/*.script.md` to `scripts/` and `actions/**/*.prompt.md` to `prompts/`, at the same path
below it, and takes the `kind:` line out of every script and prompt of the workspace. A file whose
new place is taken stays where it is and is reported; other files in `actions/` stay. It runs once
(`scriptsAndPromptsSplit` in the config file). A checkout's `.corvi/` is a repository's, so it is
not changed on its own: while it still has an `actions/` folder, the change's Files tab says so
above the tree while that repository's folder is open, and **Move them** splits it under the same rules, saying what moved
and what stayed. Its files work where they are until then; the move is a change to the checkout
like any other, to commit with the rest.

### Turning a file off

Every script, prompt, workflow step, workflow template, harness profile and subagent profile has an
`enabled` field, `true` when absent. **Turn off** and **Turn on**, in a file's right-click menu in
the Configuration view, write `enabled: false` into the file or take it out, and change nothing
else. A file that is off stays in the tree, dimmed, so it can be turned on again; elsewhere it is
not offered:

| Kind | Turned off |
| --- | --- |
| Script or prompt | not in the change's menu or `corvi script list` / `corvi prompt list`; running it is refused |
| Workflow step | not in the toolbox or `corvi workflow library`; `workflow add` is refused, and workflows that already copied it are unaffected |
| Workflow template | not offered to attach, or as a block in the toolbox; attaching it by name is refused |
| Harness profile | not in the selectors, unless it is the one already selected; it still works as another profile's base |
| Subagent profile | not offered to create or in `corvi subagent profile list`; `subagent create` is refused |

A file that is off still hides the same path in the less specific places: turning off a
workspace's copy of `brief` means the change has no such prompt, not that the built-in comes back.
That is how a built-in is turned off: copy it to the workspace and turn the copy off. A harness
profile's copy turned off leaves the selectors as any profile does, and with no default chosen the
harness runs its built-in; to stop offering a harness at all, turn it off in Settings › Harnesses.

## Workflow templates and workflow steps

A change's [workflow](changes.md#workflows) is copied from a **workflow template**, a YAML file of
steps and the edges between them, and its toolbox offers **workflow steps**, Markdown files with
YAML frontmatter (`label`, `kind: agent|user`, `halt`, `phase`, `outcomes`, `enabled`) and the step's instructions as the
body. `phase` (Ideation, Implementation, Verification or Blocked; optional) is the phase the
change moves to when the workflow arrives at the step. `outcomes` (`[approved, changes-requested]`;
optional) are the results the step can finish with: the instructions say when to pick which, and
each workflow says where they lead.
Placeholders such as `{plan}` and `{id}` in instructions are filled when the agent reads them.

A template's step usually points to a workflow step file rather than copying it:
`{ id: review, step: agent-review, position: { x: 0, y: 320 } }` is the step file `agent-review`,
under the template's own id `review`. Such a step takes nothing else from the template — its
label, kind, halt, phase, outcomes and instructions are the file's, as the most specific scope has it — so
editing the step file changes every template that points to it. A step written out in full
(`label`, `kind`, `instructions`, … with no `step`) is the template's own. A template whose step
file is missing is not offered to changes; attaching it by name, and its editor, say which file.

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

On the graph editor a step that points to a file is tagged with that file and read-only, with
**Edit step file** and **Make a copy** (which writes it out in full in this template). A step
written out in full is tagged **copy**; **Save to catalogue…** on it writes the step file and makes
the template point to it.
The toolbox's **Workflows** are the other templates: drag one onto the canvas to add it as a block,
drawn as one step with its number of steps. The inspector lists the steps in it and the outcomes it
ends with, and offers **Open template**, which opens the inner template in the same editor (asking
first to save unsaved edits) with **Back to** the one it came from — Save and Cancel go back there
too — and **Write out here**, which replaces the block with the inner template's steps, framed as a
block (`feature.plan`, and an entry under `blocks`) and edited in this template without touching the
other one.

The other way round, Ctrl-, ⌘- or Shift-click steps of a workspace template (or draw a box
around them with Shift held) and choose **Make a template of these steps…** in the inspector or on a
right-click: the steps and the connections between them are saved as a new template, in the place
the dialog says, and a block pointing to it takes their place. The connections into them become the
block's way in, so they must all lead to one step; the ones out of them become its ways out, so each
outcome must lead one way. Steps that cannot be one block are refused with why, before anything is
saved. Steps that point to a file keep pointing to it in the new template. **Delete** removes all the
chosen steps, after asking once.

Attaching a template copies every step into the change's workflow, so editing the change's
workflow, or a step file later, never changes the other. The copy remembers its step file, and
saving the workflow as a template points to that file again while the step still matches it and
the template's scope can see it; otherwise the step is written out in full. Saving one of a
change's steps to the catalogue makes that file the one it remembers.

A block is copied as its steps, their ids starting with the block's (`feature.plan`), and the copy
remembers the block (`block` on the steps, and an entry under `blocks` with its name, template and
instructions). Saving the workflow as a template writes the block again while its steps and
connections are still that template's; otherwise its steps are written out.

Both are files in the [Configuration view](#the-configuration-view) (`.workflow.yaml` and
`.step.md`). A template's `step:` and `workflow:` name a file by its name, its path or its key, and
a name is looked for in the template's own place first: the checkout's, then the workspace's, then
the built-ins. A template
opens on the same graph editor as a change's Workflow tab. `corvi setup workflow-templates list`
and `corvi setup workflow-steps list` show the files as written, with their problems.

`defaultWorkflow` (Settings › Ideation, global or per workspace) names the template a new change
starts on, by name (`feature`) or key (`builtin:feature`, `workspace:team/daily`). It is empty by
default: a change starts
without a workflow until you choose one.

The [feedback orchestrator](interface.md#automated-pickup-and-the-orchestrator) has four settings
(Settings › Ideation, global or per workspace; the Orchestrator tab edits the workspace's own):

- `orchestratorMaxActive`: how many changes of its workspace may have an agent working at the same
  time: the ones it started, and the ones whose agent you started yourself. A whole number, 1 or
  more, 3 by default.
- `orchestratorMaxOpen`: how many of the changes it started may be open at once, working or waiting
  for you. A change frees its place when it is completed or cancelled. A whole number, 1 or more; no
  limit by default.
- `orchestratorCooldownSeconds`: how long a change keeps its slot after its agent stops working, so
  an answer you type straight away does not let another change start in between. A whole number, 0
  or more (0 frees the slot at once), 60 by default.
- `orchestratorHarnessProfile`: the harness profile its own pane runs, by key
  (`workspace:claude-opus`).
  Empty: the default user harness profile.

## Harnesses and harness profiles

A **harness** is the program a pane runs: `pi`, `opencode`, `claude` (Claude Code) or `antigravity` (the Antigravity
CLI, `agy`). A **harness profile** is a named
environment for one of them: the model and thinking effort, the extra models, the instructions,
and which extensions, skills, packages and MCP servers a pane starts with. One `.harness.md` file
per harness profile, in the [Configuration view](#the-configuration-view). Corvi ships `pi`, `pi-bare`, `opencode`, `claude` and `antigravity`, read in
place under the `builtin:` key.

`enabled: false` takes a profile out of the selectors without deleting it
([turning a file off](#turning-a-file-off)); it is not inherited.
`harness:` names the program; `basedOnHarnessProfile:` names the profile a file is layered on, by
name (`pi-bare`), path or key (`builtin:pi`). One key, one meaning: `harness:` never names a profile.
Only a built-in chain end declares the program (a file that switches it is an error); every other
file inherits it. A workspace file named like a built-in (`claude.harness.md`) hides it: a name
means the workspace's file, and a pane or subagent with no profile chosen runs it, as long as it is
on, reads and runs that harness. A choice stored as `builtin:claude` stays the shipped one, which
selectors then show only where it is chosen. Such a file without a base is based on the built-in it
hides (naming the base takes its key, `builtin:claude`: its own name would be itself); any other
file without a base inherits the default harness's built-in profile (`pi`'s). A repository's file
cannot take a built-in's name: it is not read, with that reason. A `harness:` that names no harness Corvi has is an error naming it, usually a profile's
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
and when a profile file is saved. The resolved view beside the editor shows the chain, every
item's effective state and origin, and any warnings; the same plan writes the directory the pane
starts with.

Only pi generates an environment from a profile. opencode takes only `model`, written
`provider/model` or `provider/model#variant` (in the pane's `OPENCODE_CONFIG_CONTENT`, and on the session
of a subagent or of a window that starts on a prompt, which is made with the model before opencode
opens it, and whose prompt Corvi's opencode plugin submits when it is installed; the provider is
required: a session whose model has none runs on opencode's default), and
`claude` takes `model` and `effort` (`--model`, `--effort`, for the levels Claude Code accepts:
`low`, `medium`, `high`, `xhigh`, `max`); every other field or level set on one of those profiles
is shown as a warning and not passed (the skills section, which both act on, is the exception:
[skills](#which-skills-a-pane-gets)). Claude Code keeps everything from `~/.claude` — your login,
settings, `CLAUDE.md`, skills, plugins and MCP servers — and every Corvi pane adds Corvi's own
plugin through `CLAUDE_CODE_PLUGIN_DIRS` ([terminals](terminals.md#agent-status-and-the-reporter-protocol)).
A `claude` profile runs a subagent like any other; its messages are typed into the window
([subagents](subagents.md)).

`antigravity` takes `model` and `effort` the same way (`agy --model`, `--effort`, the same five
levels), and every other field is a warning. agy keeps everything from `~/.gemini` — your login,
settings, skills, plugins and MCP servers. agy asks whether you trust a directory it has not been
trusted in, and every change is a new directory, so an agy window Corvi opens trusts its own
directory for that session only (`--settings '{"trustedWorkspaces":[…]}'`, never saved); an `agy`
you type into a pane yourself still asks. Corvi's reporter and tools come from its plugin, which
is installed once ([terminals](terminals.md#agent-status-and-the-reporter-protocol)).

**Settings → Workspace → Harness profile defaults** chooses the shell-pane and subagent defaults
globally and per workspace; a change overrides both from **Actions → Harness profiles…**, and a
repository profile reaches a change through its checkout: a fresh worktree carries only files
committed (tracked) in the source repository, while an in-place checkout also offers an untracked
file there, because launch discovery reads that same directory.

**Settings → Workspace → Harnesses** lists every harness with whether its program is installed —
on the `PATH` Corvi's panes get, looked up each time the page is opened — and turns each one on or
off, globally and per workspace (`disabledHarnesses`). A harness that is off or not installed is
not offered: its profiles leave the selectors (one already selected stays, marked with why its
harness cannot run, so it can be changed), and starting a window, a subagent or the orchestrator on a
harness that is off is refused, naming this setting. A shell pane always opens.

When nothing names a profile, a pane runs the default harness's own profile: the workspace's copy of its
built-in when there is one that works, else the built-in. If that harness
is off or not installed, the first harness in Corvi's order that can run takes its place, and the
Harnesses section and `corvi harness list` say so. A default profile you chose yourself is never
replaced: if its harness cannot run, it is marked where it is chosen.

The `corvi harness` command reads the same: `list` names the harnesses this server has, with
their built-in profiles and why one cannot run here, and `profile list` and `profile show <key>`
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
  context still hold? **Mark reviewed** on the card sets it to today.
- The body: a short trade-off, and links to the guides and code that carry it out.

A workspace's principles and decisions live anywhere in its folder; a repository's live under its
`docs/` (nothing else in `docs/` is configuration), and are edited in a change's Files tab. A
repository's decision may follow from a workspace's principle, but is marked: others working on the
repository do not have it.

Either opens beside a tree of every principle and decision the file sees: principles first, each
decision under the first thing it follows from, the open one's ancestors lit. A decision takes two lines:
its name, and under it everything it follows from, each a click away. Drag the edge between the tree and
the editor to size them, or focus it and use the arrow keys; the button beside the filter hides the
tree, and the rail it leaves shows it again. Both are kept for every file. Where there is no room for
the tree beside the editor it is above it, with no edge to drag; hiding the docs makes room.
Type to filter, or `/`; ↑ and ↓ move, ← and → fold and unfold, Enter opens. The card edits the
fields, each `from` with its reason; **Add child decision…** makes a decision that follows from
the open one. A `from` that names nothing or several, a missing reason, and a cycle are marked on
the file. Renaming a file rewrites every `from` that names it, when you say so.

A repository can check its tree and write a one-line-per-node map of it for agents to read first:
Corvi's own does this with `bun run principles` (`docs/principles/README.md`), which also notes the
nodes due a review. The built-in Plan step asks the agent to name, in its approach, the principles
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
tree with why, and no pane gets it. A `SKILL.md` opens in an editor of its own: its fields are
documented beside it and can be edited in a form, and what is wrong with it (a `name` that is not
the folder's among it) is said while you type. Renaming a skill's folder in the tree rewrites its
`name` to match.

A pane's skills are links to the skill folders, so an edit needs nothing regenerated: the agent
reads the skill as it is when it next reads it (one already running may have read its description
at start). A skill added or removed changes which skills a pane is given, from its next start.

A workspace's skills are in its configuration folder, in any folder you like
(`skills/release-notes/`, `team/review/`); a repository's are in its checkout's `.corvi/`, edited in
the change's **Files** tab. In the tree a skill's folder is one item with the skill's icon, and
opening it opens its `SKILL.md`; the folder still opens to show the skill's own files, which are
not configuration (a `.prompt.md` in a skill's folder is the skill's, not a prompt). **New → skill**
in a folder's menu makes a folder of the name you type with a starting `SKILL.md`.

Two skills of one name in one place are both marked, and neither is given to a pane. A repository's
skill hides the workspace's of the same name, which is marked as hidden; a repository's skill
reaches only the changes that have that repository's checkout. The orchestrator, which is no
change's, gets the workspace's skills.

### Importing skills

**Import skill…**, in a folder's menu in a workspace (or in a checkout's `.corvi/` in the Files
tab), copies skills you already have into it. It lists, by the folder they are in, the skills each
program keeps on the machine that serves the workspace — `~/.claude/skills` (or
`$CLAUDE_CONFIG_DIR/skills`), pi's `~/.pi/agent/skills` and `~/.agents/skills` — and those in a
repository's `.claude/skills`: for a workspace, the repositories its changes use; in the Files tab,
the change's checkouts. A name the folder has already is shown and not offered. The ones you pick
are copied, a linked skill as the files it leads to, and the first copy opens.

A copy is the workspace's own from then on: Corvi does not remember where it came from, and an
update to the original does not reach it.

### Which skills a pane gets

A pane's harness profile chooses, in its `skills` section, between the program's **own** skills
(the ones it finds itself: `~/.claude/skills`, pi's skill folders, opencode's) and **Corvi's** (the
workspace's and the change's repositories'):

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
are `.subagent.md` files in the [Configuration view](#the-configuration-view).

The profile Corvi ships (`reviewer`) is turned off: no agent runs it until you copy it to a
workspace and turn the copy on. `builtin:reviewer` names the shipped one, and is refused.
`corvi subagent profile list` answers with the keys `corvi subagent create` accepts.

The frontmatter names `label` and, optionally, `basedOnHarnessProfile` (the profile the subagent
runs in, by name, path or key) and `harness` (the program, which must agree with that profile). Absent
means the change's subagent selector, then the settings default, then `builtin:pi`; a profile that
asks for `harness: opencode` while the default runs `pi` gets `builtin:opencode` instead of an
error. `model` and `effort` are passed to the resolved profile and are checked loosely, because a
model catalog changes with the harness. The rest of a profile's harness fields overlay the profile
it is based on. `phases` limits when the profile is offered: a profile that names its phases is
only offered in them, and `enabled: false` turns it off ([turning a file off](#turning-a-file-off)). The body is the initial prompt; `create` sends it rendered, with the same
facts as a prompt (`{id}`, `{title}`, `{branch}`, `{plan}`, `{state}`, `{dir}`, `{repos}`) plus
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
global value it would inherit. Fields controlled by an environment variable are locked and name
that variable. A workspace's own decision offers **use Global's**, which drops it and inherits
again. Each save keeps the file it replaces as `config.json.bak` beside it — one generation,
owner-only — so a save that went wrong is a copy away from undone.

Leaving the settings page with unsaved edits asks first — **Save and leave**, **Discard and
leave**, or **Stay**. Browser Back is held by the same question as clicking away. Reloading the
page is not: the draft lives only in the page.

The server validates paths, workspace names/IDs, environment names, and worktree-copy names at
both scopes. Relative location paths and entries such as `../.ssh` in `worktreeCopy` are refused.
Saving preserves unrecognized file keys rather than discarding content from another version.

## Credentials

GitHub and Azure DevOps use your CLI credentials (`gh auth login`, `az login`). Jira uses its
configured email and API token over HTTP basic authentication.

A remote workspace's device token is a credential too. It lives in `config.json`, owner-only.
Every **read** of it is masked — the settings view and `GET /api/workspaces` carry a mask, and the
page is never handed the stored value. It is handed over exactly once, when it is obtained: the
settings editor's **Pair** calls the pairing helper (`POST /api/workspaces/pair-remote`), which
redeems a code on the remote and returns the raw token for the editor to store, and the
gateway/CLI obtain one through `POST /api/devices/pairing-codes/redeem`. A mask (or an omitted
token) keeps the stored one only while `remote.url` and `remote.workspace` are unchanged; changing
the target drops it, and the workspace has to be paired again. Treat `config.json` as a secret
when a remote workspace is configured, exactly as with a Jira token.

A Jira `token` in settings takes precedence over the variable named by `tokenEnv` (default
`JIRA_API_TOKEN`). The client receives a mask, not the stored token. Leaving the mask unchanged
preserves it; clearing the field returns to the environment-variable fallback. Config saves use
owner-only permissions (`0600`). Never share this file or an unredacted log as a bug report.

The root `extensionSettings.jira` is the default site. Workspace settings override it field by
field: `server`, `email`, `project`, `board`, `token`, and `tokenEnv`. A workspace with its own
`tokenEnv` uses that variable instead of inheriting the default site's stored token. The board is
automatically selected for a project with one board — the board located in the project, or failing
that, the one whose filter names it; otherwise Corvi asks you to choose.

Azure DevOps settings likewise support a workspace-specific organization/project. Empty values
can fall back to `az devops configure`.

## Workspaces

A workspace is a configured context such as a client or personal projects: an identity (`id`,
`name`) and a `settings` scope over the same settings the global level holds. The settings page
shows the two scopes as `Global` and one tab per workspace.

A workspace is also **local or remote**. A remote workspace is a normal entry beside the local
ones, but it names a workspace on another server and carries no settings of its own:

```json
{
  "id": "remote-acme",
  "name": "Acme (other machine)",
  "remote": { "url": "https://other-machine.tailnet.ts.net", "workspace": "acme", "token": "…" }
}
```

The local `id` is the workspace's identity in this client; `remote.workspace` is the id of the
workspace on the **remote** server, and `remote.url` is that server's published base URL (see
[local and remote access](#local-and-remote-access)). `remote` and `settings` are mutually
exclusive: a remote workspace's settings live on the server that hosts it, so Corvi refuses a save
that carries both. Select it in the switcher like any other workspace — its changes are read
through the local server's gateway and shown beside the local ones, and **All work** shows both.
The settings page's editor adds, pairs, edits and removes one; see
[remote access](install.md#remote-access).

One caveat for a remote server with several workspaces: a change read from it records the id this
client knows it by, and some change-page calls — the extension issue pickers, the notes card, the
repository browser — send that as `?workspace=`. The remote resolves an id it does not know to its
first workspace, so those particular calls may read the wrong one; a remote server that hosts a
single workspace (the common case) is unaffected.

### Remote workspaces that are unavailable

An unreachable remote workspace is not hidden and does not empty the page. The workspace menu and
the selected workspace's label suffix it **(Unavailable)**; the retained changes stay in the
navigation column without a suffix of their own. Choosing it keeps
the last answer that arrived. A banner across the top of the content names it — `<name> is
unavailable: <reason>` — with two controls: **Retry now** asks for an immediate check of that
workspace, and **Local settings** opens Settings, which is local and reaches no remote.

While a remote is unavailable, Corvi keeps the last successfully read data in memory and marks it
stale: the overview cards and the change header carry the stale marker, and the banner names the
source; every other retained surface — the change list, plan and notes documents, dashboard
cards, windows and subagent sessions — stays readable and read-only under that banner. Nothing is
emptied and nothing is invented — the retained data is the last answer, not a current one.

Every call to the remote goes through a gate that refuses while the workspace is away, so no
request is made: no mutation is queued for the unavailable workspace and nothing is replayed when
it returns. Editors (the plan, notes and a change's rename field) hold their text and their
saves; the phase selector and the action menus are disabled; a remote terminal closes its browser
connection instead of feeding input to a shell it cannot reach. Local work — the local server, its
terminals, and Settings — is untouched.

Recovery is automatic: the background health check keeps trying, and when the workspace answers
again the retained data is re-read in place, without a reload and without changing which page you
are on. **Retry now** just asks for that check immediately. A save that never left the browser is
reported as unsent rather than sent later, and a write that may have reached the remote before the
target changed is reported as an unknown outcome rather than replayed.

A remote capability is bound to the exact target it was acquired for: the workspace's `url`,
`remote.workspace` and token, together with the target's generation — an opaque random value the
server mints whenever the target changes, never derived from the credential. Changing the target
does not carry anything across — the old target's cached data, in-flight reads and queued writes
are retired, and a request or a save still holding the old capability is refused as belonging to a
changed target rather than reaching the new one. Each target has its own cache, so the same change
id on two targets is two different changes.

#### What the reason means

The banner's sentence is the diagnosis, and which sentence it is tells you where to look. The health
check opens `<remote.url>/api/events` with the workspace's token, so the reachability it tests is
available from any machine on the tailnet — without a token, which is why `401` here is the good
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

Two of these are the same publication seen from both sides, and are worth reading together: a
published server whose app is closed answers 502, while a server nobody published refuses the
connection. Neither is Corvi guessing — each is what the socket or the proxy said.

The workspace switcher filters changes and available features. **All work** is a filter, not a
workspace. With no configured workspace, Corvi supplies a default. Changes without a recorded
workspace belong to the first workspace. A direct link can still open a change outside the
currently selected filter. Each browser window keeps its own selection.

The `extensions` list selects included features/integrations; the workspace's list overrides the
global one. An omitted list enables all; an empty list enables none; a nonempty list is the
complete selection. Jira and GitHub issues can both be enabled for one change. The settings page
provides switches, so manual editing is optional.

`env` values are applied to the scope's CLI operations, with `~` expanded for paths. This allows
separate GitHub accounts or Azure logins in simultaneous workspaces. Requests about a change use
that change's workspace; other views use the selected workspace. Cached answers must remain
separate for different contexts and credentials.

## Environment overrides

An override wins at every scope — the settings page shows the field locked and names the
variable. Common variables include:

| Variable | Purpose |
| --- | --- |
| `CORVI_CONFIG` | Config file path |
| `CORVI_ROOT`, `CORVI_ARCHIVE_ROOT` | Change and archive locations |
| `CORVI_REPOSITORIES_DIRECTORY` | Repository browser start |
| `CORVI_PORT` | Development/server port; the desktop chooses its own |
| `CORVI_WORKTREE_COPY` | Worktree-copy names; empty disables copying |
| `CORVI_CACHE` | Cache file path |
| `CORVI_PARALLEL` | Maximum concurrent CLI operations, default 8 |
| `CORVI_CLI_TIMEOUT` | CLI timeout in seconds, default 120; 0 disables |
| `CORVI_TRACE` | CLI timing diagnostics |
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
  as an `Authorization: Bearer` header (the gateway and CLI) or an `HttpOnly`, `Secure`,
  `SameSite=Strict` cookie (the remote page). Two routes are the exception —
  `POST /api/devices/pairing-codes/redeem` and `POST /api/devices/pair` — because pairing happens
  before a token exists.

Trust is therefore a property of the listener, not of the peer address: through `tailscale serve`
the server sees every connection from `127.0.0.1`. A paired device acts as you — full access,
the same trust the local listener already has — so pair only devices you control, and revoke one
under Settings → Remote → Devices when it is lost. See [install](install.md#remote-access) for the setup.
