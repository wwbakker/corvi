# Configuration

Corvi reads `~/.config/corvi/config.json`; `CORVI_CONFIG` overrides its location. The settings page
at `/settings` edits the same file.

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
  editor. Literal Markdown, nothing substituted. The shipped default is a lone `# `, a heading with no
  title. An empty value leaves new plans empty.
- `notificationSound`: whether a notification plays the system sound. Absent means yes. `false`
  silences every kind of event, whatever `notifications` says.
- `notifications`: how each kind of [event](interface.md#events) tells you, by its name, as in
  `{"agent.done": "toast", "change.completed": "silent"}`. A level is `off`, `toast` (a message
  inside Corvi only), `silent` (a desktop notification without sound) or `sound` (one with sound).
  Absent, `agent.input`, `agent.done` and `script.ended` are `sound` and every other kind is `off`. A
  workspace overrides the kinds it names and inherits the rest. The names are the ones
  `corvi events list` prints.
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

Scripts, prompts, workflow steps and templates, harness profiles, subagent profiles and container
profiles are files, and the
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
| `.container.md` | a [container profile](#container-profiles): what a session's container is made from |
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
`basedOnHarnessProfile:`, a script's or a subagent profile's `container:`, a workspace setting such as
`defaultWorkflow` or `runner`, or a change's harness profile selections and runner) Corvi lists them first: **Rewrite** updates them in the same move, keeping the
form each used; **Move only** leaves them pointing to the old name, marked until they are fixed.
**Copy to** another place, in a file's menu, copies it there under the same path. A file that
does not read is marked with why, as is one whose references do not resolve.

A file opens in an editor with its fields' documentation beside it; completions and underlined
mistakes help while you type. **Form**, **Text** and, for a file that is prose,
[**View**](interface.md#reading-markdown) switch between views of the same draft. The form
rewrites only the field you change: your comments, the order of the keys and any key Corvi does not
read stay as written, and choosing a field's default removes it from the file. A workflow template opens
on the graph editor, with its YAML a click away.

**Save** writes against the version the file was opened at, so a file changed on disk since is not
overwritten. Leaving a file with unsaved edits asks first. **Cancel** drops the draft. What you
type while a save is on its way (**Saving…**) stays, unsaved.

The files Corvi ships are the **Built-in** folder: read-only, and a later version's text is the one you
get. **Copy to** a workspace gives you a copy of the same name, which hides the built-in there and is
yours to edit or turn off (`builtin:<name>` still names the shipped one).

A workspace file that hides a built-in is marked **copy** while its text is still the shipped one and
**edited** once changed. A later version's text never reaches your copy. Its menu has **Compare with the
built-in**, **Open the built-in**, and **Reset to built-in**, which deletes your copy; a choice that stored
the file's own `workspace:` key then names nothing, and the question says so.

**Compare with the built-in** (also a link above the file's editor) has two layouts, and Corvi remembers
which you chose: **Unified** shows your file with the built-in's lines struck out above the ones you
changed, **Side by side** shows the built-in on the left and your file on the right. You edit your file in
either. **Use the built-in's** at a difference (the arrow between the texts, side by side) puts the
built-in's lines in place of yours; nothing is written until **Save**. Corvi does not record which version
a copy came from, so it cannot say which of the two changed a line.

An older Corvi kept a **Global** folder of files beside the config file (`actions/`, `harnesses/`,
`subagents/`, `workflow-steps/`, `workflow-templates/`). Corvi no longer reads or converts them, and
says so when it starts and finds one. To convert them, start Corvi once at commit `7583bd51`: it
copies your files into each workspace and gives them their typed names. Then start this version.

## Scripts and prompts

A **script** is a shell command Corvi runs (`<name>.script.md`); a **prompt** is text Corvi sends to
an agent (`<name>.prompt.md`). Each is one file: YAML frontmatter for where it goes and the body for
the command or the text. The extension says which it is. The change's **Actions** menu lists them; `corvi script list|run` and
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
| `backend` | `host` or `container`: where its window runs (`target: new` only); the change's when absent |
| `container` | the [container profile](#container-profiles) its window runs in; naming one asks for a container |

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
agent: elsewhere the menu shows it disabled, saying why, and the CLI's run is refused.

Corvi ships two prompts. `brief` (**Send PLAN.md instructions**) is offered in Ideation. `workflow`
(**Follow the workflow**) is the prompt the workflow step button's first entry pastes, and the
first prompt of an agent a change starts on its workflow: it tells the agent to read the workflow
and its current step through Corvi's tools and go on. Sent from the menu (or `corvi prompt run`) on
a change with no workflow, it is refused: attach one on the **Workflow** tab first.

The body is filled with the change's facts when it runs: `{id}`, `{title}`, `{branch}`, `{plan}`
(the plan file's path), `{state}`, `{dir}` (the change's directory), `{repos}` (the names of its
checkouts) and `{checkout}`: for a repository's own script or prompt the directory of the checkout
it came from, and the change's directory for any other. A script gets them shell-quoted.

A script into a new window closes its window when it ends, unless a field says otherwise:

| Fields | Window | You are told |
| --- | --- | --- |
| `keepOpen: true` | stays | no |
| `notify: true` | stays | when it ends |
| `notify: true`, `keepOpen: false` | closes on success, stays on failure | when it ends |
| `notify: on-failure` | closes on success, stays on failure | only when it fails |

With `onCreate: true` (and `target: new`) Corvi also runs the script by itself to set up new worktrees:
when a change is created, gets a repository, is reopened, or a checkout's **Create worktree** retry makes
one. It runs once for the worktrees made then, from the change's directory, in a window of its own, so
the change does not wait for it, but an agent started with the change does
([worktrees](changes.md#what-a-new-worktree-inherits)). A repository's own script runs only for a new worktree of that
repository, and reaches it with `{checkout}` (`cd {checkout} && …`).

- A checkout used in place, or a worktree that was already there, is not set up: run the script from the
  menu.
- A checkout that fails does not hold back the others.
- A script that is turned off, or not offered in the new change's phase, does not run. One that cannot
  start is reported with the change's other setup problems.

The same path in a more specific place hides the less specific one (repository, then workspace, then
built-in): a checkout's `.corvi/scripts/test.script.md` replaces the workspace's
`scripts/test.script.md`. Files at different paths are different files, and a script and a prompt never
hide each other. `corvi script files` and `corvi prompt files` show each file as written.

Scripts and prompts are not handed to a harness as slash commands.

A checkout whose `.corvi/` still has an `actions/` folder, from before scripts and prompts were separate,
keeps working; **Move them**, in the change's Files tab, splits it, as a change to commit.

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

On the graph editor:

- A step that points to a file is read-only, with **Edit step file** and **Make a copy**, which writes it
  out in this template. A step written out is tagged **copy**; **Save to catalogue…** writes the step file
  and points to it.
- Drag one of the toolbox's **Workflows** onto the canvas to add it as a block. **Open template** opens
  the inner one, and **Write out here** replaces the block with its steps.
- To turn steps into a block, select them in a workspace template (Ctrl-, ⌘- or Shift-click, or a box
  drawn with Shift held) and choose **Make a template of these steps…**. The connections into them must
  all lead to one step, and each outcome out of them must lead one way; otherwise it is refused with why.
  **Delete** removes all the chosen steps, after asking once.

Attaching a template copies every step into the change's workflow, so editing the change's workflow, or
a step file later, never changes the other. The copy remembers its step file or block (block steps get
ids such as `feature.plan`). Saving the workflow as a template points to that file or block again while
it still matches and the template's place can see it; otherwise the steps are written out in full.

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

Only pi generates an environment from a profile. The others keep everything from their own
configuration (`~/.claude`, `~/.gemini`, opencode's) and take these fields; any other is shown as a
warning and not passed, except the [skills section](#which-skills-a-pane-gets).

| Harness | Fields |
| --- | --- |
| `opencode` | `model`, as `provider/model` or `provider/model#variant`. The provider is required: without one the session runs on opencode's default |
| `claude`, `antigravity` | `model`, and `effort` (`low`, `medium`, `high`, `xhigh`, `max`) |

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

Either opens beside a tree of every principle and decision the file sees, each decision under the first
thing it follows from, with everything it follows from under its name. Drag the edge between the tree
and the editor to size them; the button beside the filter hides the tree. The card edits the fields;
**Add child decision…** makes a decision that follows from the open one. A `from` that names nothing or
several, a missing reason, and a cycle are marked on the file.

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
tree with why, and no pane gets it. Renaming a skill's folder in the tree rewrites its `name`.

A workspace's skills are in its configuration folder, in any folder you like
(`skills/release-notes/`, `team/review/`); a repository's are in its checkout's `.corvi/`, edited in
the change's **Files** tab. The other files in a skill's folder are the skill's own, not configuration (a `.prompt.md` there is not a prompt). **New → skill**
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
are copied, and an update to the original does not reach the copy.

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
only offered in them, and `enabled: false`
[turns it off](#turning-a-file-off). The body is the initial prompt; `create` sends it rendered, with the same
facts as a prompt (`{id}`, `{title}`, `{branch}`, `{plan}`, `{state}`, `{dir}`, `{repos}`) plus
`{prompt}`, which the delegating task text fills in — or, without it, the task is appended as a
final `## Task` section. An absent or empty task fills `{prompt}` with "Please await your initial
instructions." (a body-less profile sends that text alone). A file that does not parse is marked
with its reasons.

`backend` (`host` or `container`) and `container` (a [container profile](#container-profiles))
say where the profile's subagents run, over what the change says; `corvi subagent create` takes
`--backend`, `--container` and `--worker` over those.

A created subagent pins the harness profile only when someone chose one — the profile's own base
or the change's selector. A default resolved from Settings is not pinned, so a later change there
reaches the subagent on its next start; the program is always pinned, because it decides the
command. **Continue** and the card's other actions reuse that choice, and the card says which
profile runs and why: an unpinned subagent names the profile its next start runs in, as
`corvi subagent show` does.

## Workers and containers

A **worker** is the process that holds a change's terminals, script windows and subagents. The one
on this machine is always there and is called `local`. The [Workers page](interface.md#workers) lists the workers with
what each has (`corvi worker list` prints the same): its backends, the agent programs found on it,
and how many sessions it holds. A worker has the `host` backend, which runs a session on the
machine itself, and the `container` backend while `docker` or `podman` answers there
(`CORVI_CONTAINER_RUNTIME` names another program).

Where a session runs is decided level by level, each one stating only what it cares about: the
global setting `runner`, the workspace's, the change's own, a script's or a subagent profile's
`backend` and `container`, and what the request asks (the **Runs** choice of the new-terminal dialog,
`--backend`, `--container` and `--worker` on `corvi script run` and `corvi subagent create`). With
nothing said anywhere a session runs on this machine itself, as it always did.

```json
{
  "runner": { "backend": "container", "container": "node" },
  "containerVariables": { "NPM_TOKEN": "…" }
}
```

Every container of a change gets:

- the change's directory at its own path, read and write, as the worker's user;
- an empty home directory of the session's own, with the user's git name and address in it;
- of the real home only where each agent program keeps its state (`~/.claude` and `~/.claude.json`,
  `~/.pi/agent`, opencode's and agy's directories), so the agent is logged in and a session it
  writes can be resumed on the host by its id;
- Corvi's checkout, read only, with `corvi` first on the image's `PATH`, and the API through a
  socket (`CORVI_URL=unix:…`).

It does not get the rest of your home: no SSH keys, no `gh` login, no global git configuration
beyond your name. Add what a project needs as a mount of a workspace's profile.

**A container is an environment, not a sandbox.** The agent in it writes the change's files, uses
your login for its program and can ask Corvi for anything a pane may ask. It keeps a project's
programs off your machine and gives a change another system to build on; it does not confine an
agent.

A container needs every checkout of the change to be a **clone**: a linked worktree and a checkout
in place depend on a repository outside the change's directory. A session that cannot run where it
was asked to is refused with the reason, never run somewhere else: no such worker, no container
backend on it, a checkout that is not a clone, or no usable profile of that name (none, several, one
turned off, or one that does not read).

A setup (`onCreate`) script runs where the change's terminals run. A container the change's agent
is started in for the first time is set up first, once, and the agent waits for it as it does for a
new change; `environments.json` beside the change's record names the containers that were. A
terminal or a subagent you open in another container sets nothing up: run the script there
yourself (`corvi script run <key> --container <profile>`).

Limits to know: build output git ignores (`node_modules`, `target`) is shared between the host and the containers of one
worker, so give a profile its own directory for it when the systems differ. The socket does not
work with Docker Desktop on macOS, where a bind-mounted unix socket cannot be connected to.

### Worker pools

A **pool** limits how many sessions of a workspace run at once in one place. Without pools nothing is
limited. Make them on **Settings › Workers › Pools**, or in the settings file:

```json
{
  "pools": [
    { "name": "node", "target": { "backend": "container", "container": "node" }, "active": 2, "total": 6 },
    { "name": "host", "target": { "backend": "host" }, "active": 3, "total": 10 }
  ],
  "poolCooldownSeconds": 60
}
```

- `target` says which sessions the pool is for, with the fields of a `runner`: a worker or labels, a
  backend, a container profile. No worker means this machine. A session is in the **first** pool of the
  list it fits; one that fits none has no limit.
- `active` is how many may be **working**, `total` how many may be **open**. An agent works while it is on a
  turn, and for `poolCooldownSeconds` after it, so an answer you type straight away finds its slot
  still there. A script works while it runs, and a shell while a command runs in it. An idle shell on
  the machine itself takes no slot at all; one in a container is open.
- A workspace's own list replaces the global one whole, and an empty list means no limits there. Each
  workspace counts only its own sessions.

**What waits.** A script run or a subagent that is asked for with `corvi` or an agent's tools waits when its
pool is at either limit, and starts by itself, oldest first, when there is room. The answer names the pool
and the place in the queue. What you open yourself (a terminal, an agent, a script from the page), a
change's own agent and its setup scripts never wait, but they count, so a pool can be over its limits. An
agent that goes on working after a pause is never held back either.

What cannot run at all (no such worker, no such profile) is refused at once instead of queued. When
something can no longer be placed at its turn, it stays in the queue with the reason, and those behind
it go on.

The queue is kept with the change and survives a restart of Corvi. Completing or cancelling a change drops
what it had waiting. A queued script is read again when it starts; one that then cannot open is an
[event](interface.md#events). An agent waiting in `corvi subagent await` is not working, but it is open: keep
`total` above the number of agents that delegate, or their subagents have no slot to start in. Corvi says when a
pool cannot move by itself: on the Workers page, in the answer of `corvi subagent await`, and as a
notification.

`corvi worker pools` prints the pools with their queues. The orchestrator's own limits are separate: they
count changes, not sessions.

### Container profiles

A **container profile** says what a container is made from. It is a file, `<name>.container.md`, in
a workspace or in a repository's `.corvi/`; the file's name is how a target names it (`node`), and
the [Configuration view](#the-configuration-view) makes and edits it. The body is the Containerfile:

```markdown
---
label: Node with Bun and Chromium
ports: [3000]
env: [NPM_TOKEN]
mounts:
  - { source: ~/.cache/npm, target: /cache }
---
FROM node:24-bookworm
RUN npm install -g bun && npx playwright install --with-deps chromium
```

| Field | Meaning |
| --- | --- |
| `label` | How the pickers name it (the new-terminal dialog, Settings › Workers). Required. |
| `image` | A ready-made image the runtime has or can pull (`node:24`), in place of a body: a profile is one or the other. |
| `ports` | Ports published on the worker's own loopback, under the same number. |
| `mounts` | What of the machine is added to every container of the profile: `source`, `target` (absent: the same path), `readOnly`. Not in a repository's file. |
| `env` | The names of the variables its containers get. Their values are in **Settings › Workers › Container variables**, never in the file. |
| `enabled` | `false` turns it off: a target that names it is refused. |

The body is built into an image named by its text, with the **folder the file is in** as the build
context: `COPY` and `ADD` read what lies beside the file (`COPY setup.sh /`). It is built again when
the body changes, and, for a body with a `COPY` or `ADD` line, when a file of that folder changes
(other `.container.md` files aside). Keep a profile that copies files in a folder of its own, since the
whole folder is sent to the build and read to tell whether it changed. A value that is not a
secret is an `ENV` line. A variable a profile names with no value in the settings is not set, and the file is
marked so. The values are stored in the settings file (`containerVariables`, the global one and each
workspace's, a workspace's over Global's by name) and shown as a mask afterwards.

The built-in `default` profile is Corvi's own Containerfile: Node, git, a shell and the **agent
programs** this machine has, at the same versions, but for the ones turned off in Settings ›
Harnesses. It is what a container asked for with no profile runs in; a workspace's
`default.container.md` hides it there. To choose which programs are in the image, copy it to the
workspace and delete the `ARG CORVI_…_VERSION` line of each one to leave out: the harness itself
stays on, and runs on the machine as before.

Any profile can have the programs: Corvi writes the machine's version into a line
`ARG CORVI_CLAUDE_VERSION` (or `CORVI_PI_VERSION`, `CORVI_OPENCODE_VERSION`,
`CORVI_ANTIGRAVITY_VERSION`) before it builds the body, and leaves it empty for a program that is off
or not installed. After an upgrade of the program the next container builds the image again; a
session that is open keeps the version it has. A program that could not be installed says so when it
is run: remove the image under **Built images** to try again. With all four programs the image is
about 1.8 GB, and 0.3 GB with none.

A repository's file may not mount anything of the machine, nor take a built-in's name: checking
out a repository does not change what a change's containers see unless someone chooses its profile.
A name two repositories both have is refused until the target says which (`repository:api:node`).

Each body is an image of its own, so an edited profile leaves its old image behind. **Settings ›
Workers › Built images** lists the images this machine's worker built, with the profile files that
build each now; **Remove unused** removes those no file builds and no container was made from, and **Remove** beside one removes it
alone. One removed is built again, from the start, the next time a container asks for that text.

### A worker on another machine

Another machine can run a change's agents, shells and scripts: a Mac for an iOS build, a bigger machine for
a long test run. It needs a checkout of Corvi (the same commit as the server's), Node 24, git and
`tar` (it does not start without them), and it must be able to reach the server's address. It opens
no port of its own.

1. On **Settings › Workers**, choose **Add a worker**. The page shows two commands with a code in
   them; the code works once and expires after a few minutes. In the app, the address in them is the
   one [published to your tailnet](install.md#remote-access); with none published, put in one that the
   other machine can reach.
2. On the other machine, in the checkout, run them:

   ```sh
   bun run worker pair http://server.example:5173 ABCD-EFGH --name mac
   bun run worker start --label os=darwin --label xcode=16
   ```

   (`bun run worker` is `apps/worker/bin/corvi-worker`, which a service unit names by its path.)
   `pair` stores the worker's token in `~/.local/state/corvi-worker/worker.json`, readable by you
   alone (`--state <dir>` names another directory, for both commands). `start` keeps running and
   reconnects by itself. `--label` adds labels to the two every worker has (`os`, `arch`).

The worker then appears on the [Workers page](interface.md#workers) with its labels. Ask for it by name or by label wherever a
runner is given: `{ "runner": { "worker": "mac" } }` or `{ "runner": { "selector": { "os": "darwin" } } }`
in the settings, on a change, on a script, or `--worker mac` on the command line. Of the
workers a selector matches, one that can run the session comes first, then the one the change's checkouts
are on, then one whose [pool](#worker-pools) has room, then this machine, then the others by name.

To keep a worker running, start it from the service manager of its machine. With systemd
(`~/.config/systemd/user/corvi-worker.service`, then `systemctl --user enable --now corvi-worker`;
`loginctl enable-linger` keeps it running while you are not logged in):

```ini
[Unit]
Description=Corvi worker

[Service]
WorkingDirectory=%h/corvi
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=%h/corvi/apps/worker/bin/corvi-worker start --label os=linux
Restart=always
RestartSec=5
KillMode=process

[Install]
WantedBy=default.target
```

`KillMode=process` leaves the sessions running when the service stops or restarts; without it systemd
ends them too. systemd then logs that it found left-over processes: those are the sessions.

With launchd (`~/Library/LaunchAgents/dev.corvi.worker.plist`, then
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.corvi.worker.plist`; `launchctl bootout
gui/$(id -u)/dev.corvi.worker` stops it; `AbandonProcessGroup` is there for the sessions, as
`KillMode` is above):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.corvi.worker</string>
  <key>WorkingDirectory</key><string>/Users/you/corvi</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/you/corvi/apps/worker/bin/corvi-worker</string>
    <string>start</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>AbandonProcessGroup</key><true/>
</dict>
</plist>
```

A service does not read your shell's start-up files: its `PATH` is the one in the unit. It has to have
the directories of Node, git and the agent programs, and the sessions there start with it.

**Where the files are.** A change's checkouts live on one machine at a time, their *home*. When a
session is opened on another worker, the checkouts are copied there first (as git sees them:
tracked and untracked files and `.git`, never what git ignores), and every later session of the
change runs there. While they are away, the review, the file tree, and reading and saving a file
in the page show the files on the worker; creating, moving and deleting files from the page are
refused. When the last session there ends, the checkouts come back to the server by themselves, and
another worker can go on from them. A return that fails is tried again, at first after a few seconds
and then up to a minute apart. A session asked for on another machine while one still runs on
the home is refused: end it first. Only **clone** checkouts can move. Dependencies and build output
do not travel, and no setup script runs there by itself: run the change's own
(`corvi script run <key> --worker mac`) when the worker needs it.

Completing or cancelling a change whose checkouts are away brings them back first, so what was
committed on the worker is kept; it fails while the worker cannot be reached. The change's
repositories cannot be added or removed while its checkouts are away.

`PLAN.md` is given to the worker and brought back. If it was changed in both places meanwhile, the
newer one stands and the other is kept beside it as `PLAN.conflict.md`.

**If the connection drops**, the sessions go on running on the worker; when it reconnects the
terminals continue with what was printed meanwhile. **If a worker will not return**, choose **Give
up** on it: the changes whose checkouts were there go on from the copy last handed over to the
server, and what was done on the worker since is lost. **Revoke** cuts a worker off for good and
does the same for its changes. Sessions still running on a revoked worker are not stopped by this:
stop them on that machine.

**An agent there runs as it does here.** An agent or subagent opened on a worker of another machine
gets the server machine's login and your own settings, copied into a directory under the worker's
root; the worker machine's own login is never used. The program itself must be installed there: a subagent
whose program is not on the worker's `PATH` is refused. The
change's earlier conversations go with it and what is said there comes back with the checkouts, so
a session is resumed on whichever machine the change is on (Antigravity's are not, see below). The copy on the worker is removed when
the checkouts return.

| Agent | What goes, beside the login and the change's conversations | What does not |
| --- | --- | --- |
| Claude Code | what it remembers of the change's directories, its global file, `settings.json`, `CLAUDE.md`, agents, commands, skills and rules | plugins, and files a hook or the status line runs |
| pi | models, key bindings, prompts, themes, extensions, skills (`~/.agents/skills` too), and what the profile generates; npm and git packages are installed again there | packages and extensions at another local path; pi there also finds skills in that machine's own `~/.agents/skills` |
| opencode | its configuration directory, with commands, agents and plugins | its installed `node_modules`: it installs them again |
| Antigravity | its settings, `GEMINI.md`, `config` and skills | its conversations: it would go on working in the directory they began in. One made there comes back as history (`agy --conversation <id>`) |

**Keys in that machine's environment** (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` and
the like) are not used: an agent's pane gets the server machine's value, or none, and so does what
the agent runs. A plain shell there keeps them. Cloud sign-ins such as `AWS_PROFILE` are left as they
are on that machine.

What Corvi finds missing there, such as a plugin, a package or an MCP server that runs a file of your home directory, is named in a line at the top of the
agent's pane ("not on this machine: …").

When an agent renews its login on either machine, the other gets the renewed one within half a
minute; if both renew at once, log in again on the server's machine. **A login that is only in a
keyring** (Claude Code on macOS, Antigravity on most desktops) is not carried: the agent there asks
you to log in once, and Corvi keeps that login, readable by your user alone, for later stays.

A worker that is given up or revoked removes the logins it was given, at once or when it next
reaches the server. A machine that never runs the worker again keeps them: revoke the login with
its provider if the machine is lost.

An `agy` you type in a plain shell there uses that machine's own login; in an agent's pane it uses
the carried one.

What a worker on another machine does not do yet:

- **Containers.** A container on a worker of another machine is refused.
- **Ports.** A port a session listens on there is not forwarded to the server's machine.
- A worker is trusted like a pane on the server's machine: a session there can ask Corvi's API for
  what any pane may ask (not who is paired, and not the workers), and the machine reads every file
  sent to it. Pair only machines you would give a shell on the server.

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

When a new version stores something differently, Corvi converts what is on disk once, as it starts,
and lists what it has done under `migrations` in the config file. What could not be converted stays
where it was, and the server's log names it; a conversion that failed is tried again at the next
start, and is on the **Events** page.

Leaving the settings page with unsaved edits asks first: **Save and leave**, **Discard and leave**, or
**Stay**. Reloading the page does not ask, and loses them.

The server validates paths, workspace names/IDs, environment names, and worktree-copy names at
both scopes. Relative location paths and entries such as `../.ssh` in `worktreeCopy` are refused.
Saving preserves unrecognized file keys rather than discarding content from another version.

## Credentials

GitHub and Azure DevOps use your CLI credentials (`gh auth login`, `az login`). Jira uses its
configured email and API token over HTTP basic authentication.

`config.json` can hold secrets: a Jira token, and the device token of each remote workspace. It is saved
with owner-only permissions (`0600`), and the page only ever receives a mask. Never share the file or an
unredacted log as a bug report.

- A Jira `token` in settings takes precedence over the variable named by `tokenEnv` (default
  `JIRA_API_TOKEN`). Leaving the mask unchanged keeps it; clearing the field returns to the variable.
- A device token is kept only while `remote.url` and `remote.workspace` are unchanged. Changing either
  drops it, and the workspace has to be paired again.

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

An unreachable remote workspace stays in the workspace menu, marked **(Unavailable)**, and its last
successfully read data stays readable, marked stale and read-only. A banner names it and the reason,
with **Retry now** (check this workspace immediately) and **Local settings** (which reaches no remote).

Nothing is sent to the remote meanwhile, and nothing is queued or replayed when it returns:

- Editors hold their text without saving it, and the phase selector and action menus are disabled.
- A terminal disconnects instead of taking input for a shell it cannot reach.
- A save that never left the browser is reported as unsent. A write that may have reached the remote is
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
that change's workspace; other views use the selected workspace.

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
  `SameSite=Strict` cookie (the remote page). Only the two pairing routes
  work without one.

A paired device acts as you — full access,
the same trust the local listener already has — so pair only devices you control, and revoke one
under Settings → Remote → Devices when it is lost. See [install](install.md#remote-access) for the setup.
