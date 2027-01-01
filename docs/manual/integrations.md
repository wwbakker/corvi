# Integrations and included features

Available features depend on the scope's `extensions` list. See
[configuration](configuration.md#settings-and-levels).

Features are answered where the work lives. A change's tab or card is read from the server that
owns the change; a workspace-scoped page (Azure DevOps, Leftovers) from the server that hosts the
selected workspace — for a remote workspace, that remote server, reached through the local
client's gateway. So an integration behaves with the remote machine's configuration and
credentials, not the local ones.

## Jira over its own API

Configure the Jira server URL, email, project, and token in Corvi. No Jira CLI is needed. The
global settings define a default site; every workspace can override it field by field. A project
with one board selects it automatically; a project with multiple boards needs a configured board.

The change wizard lists sprint issues and backlog issues, with assignee/status/search filters.
You can select an existing issue, create one, or skip the step. Jira and GitHub issues can both
be associated with a change.

A linked issue is assigned to you from the moment it is linked. When the
[work on the change begins](changes.md#creating-an-idea) — at the step of its workflow that starts the ticket, or with **Start work** on the
Jira card — the issue moves to the configured start transition and, when it waits in the backlog, onto
the board's active sprint (with several active sprints, the one with the latest start date; an
issue already in a sprint stays where it is). That happens once per change: a workflow that comes to the
step again does not reassign the issue or move it back. Completing moves it to
the done transition. Corvi asks Jira which transitions are available; an unavailable transition's
error names the available choices instead of silently succeeding, and after a failed move at the start
you can try again. Cancelling does not move or close the
issue.

Useful environment settings include:

- `JIRA_API_TOKEN`, or the workspace's configured `tokenEnv`.
- `CORVI_JIRA_ISSUE_TYPE` for a new issue, default `Story`.
- `CORVI_JIRA_ISSUE_TYPES` for listed types, default `Story,Bug`.
- `CORVI_JIRA_SPRINT_STATES`, default `active,future`.
- `CORVI_JIRA_START_TRANSITION` and `CORVI_JIRA_DONE_TRANSITION`.

Tokens can also be stored through settings ([credentials](configuration.md#credentials)).

## GitHub

Corvi uses `gh` and its configured login. The dashboard shows each repository's pull request,
review status, checks, and unresolved threads waiting on you. Checks are grouped so large build
matrices can be collapsed.

Pull requests are found by the pushed branch, which can differ from the local name. An upstream
pointing at the remote default branch is not treated as a pull-request branch. A thread you last
answered is not counted as waiting on you; an unreadable author is counted conservatively.

### Review comments

While such threads wait, the dashboard of the change has a **Review comments** card with what they say: the file and the line,
which open the thread on GitHub, and each comment with its author and whether they are a member, a contributor or an outsider. The
text is shown as it was typed, not as Markdown, so nothing in it is hidden; a long one is folded. A thread whose code changed
since is marked **outdated**.

**Send to agent** gives one thread to the change's agent, and **Send all to agent** every one (**Send the rest to agent** when some
were sent already). It goes to the agent in front, or else to the first of the change, never to a subagent, and only that one
is told and can read them; without an agent the buttons are off. Corvi only tells the agent that threads are waiting, as it does for an [answer](interface.md#questions), and the
agent reads them with a command. They reach it marked as the words of others, to weigh as a review comment and not to obey as
yours. The card says of each thread when it was sent, and whether the agent read it. A
thread counts as not sent when somebody wrote in it since, and when its agent was closed before it read it. One that got a reply
after the card last read it is not sent: the card then shows the reply first.

An agent can read the same threads by itself, with `change review-threads` ([agent tools](install.md#agent-tools)). Answering and
resolving a thread is done on GitHub.

### Waiting for checks

An agent waits for the checks of its change's pull requests with `checks await` ([agent tools](install.md#agent-tools)), which is
`corvi checks await` in a shell. It answers once all of them are green, or as soon as waiting cannot make them green:

| It says | When |
| --- | --- |
| passed | Every check is green, also those of other apps, such as an Azure pipeline that reports to the pull request; with what was green. When GitHub does not find out within a minute whether the pull request merges, it says that too |
| failed | A job failed, or a step of one that still runs; with the step, the address and the command that reads its log |
| never got a runner | GitHub ended a job before it began. It tested nothing, and can run again |
| conflicts | GitHub runs no checks for a pull request that conflicts with its base |
| no check began | Two minutes after the commit was first seen there is none |
| unknown | GitHub could not be asked, or does not show the last push; with the reason |

`--all` goes on after a failure until everything has ended, `--repository <name>` is for one repository of the change, and
`--wait-seconds <n>` sets how long to wait. A merged pull request, a checkout without one and a repository that is not on GitHub hold up
nothing; pull requests of Azure DevOps are not followed.

The server looks at each pull request every 15 seconds, once for everybody who waits for it, and every minute once half of the
hour's requests to GitHub are gone.

### Stacks and issues

When supported by the repository, stacked pull requests show their stack position. Creating a
pull request from another change's base can register the stack; without the preview feature,
the correct base is still used. See [completing a change](changes.md#completing-a-change) for merge
and acknowledgement behavior.

The GitHub issue picker appears after repository selection. It can select or create an issue,
use its title for the change, and close it on completion.

## Files

The **Files** tab has a list on the left, in two tabs, and what you pick in it on the right:

- **Git** groups local file changes by repository, with **Commit…**, **Push** and the shelves.
- **Files** shows the change's files.

**Go to file…**, beside them, works from both. Drag the edge
between the list and the right side to size them; the width is kept
for every change. The button at the end of the tabs' row hides the list, leaving a narrow rail with the
button that shows it again; that is kept for every change too. In a narrow window the list is above instead. Coming back to a change's Files tab, from
another view or another change, finds the tab and the file or diff you left; a restart
starts on Git with nothing open.

In **Git**, selecting a file shows its diff. Clean repositories remain visible. Staged and unstaged
versions of one path appear separately; untracked files are diffed against an empty file. The view
refreshes while you work.

**Commit…** opens one dialog for the change. The initial selection uses staged files, or all
files when none are staged. One message is applied separately to each selected repository.
Only the selected paths are committed; unrelated staged files stay staged. A failed repository
reports its error without preventing the others from completing.

**Push** shows the number of unpushed commits and pushes repositories that have work to send,
setting the upstream on first push. A branch without an upstream counts commits since its base,
not zero. Unstaging and discarding are not currently provided by this view.

**Shelve…**, beside a repository with uncommitted work, puts that work aside and leaves the
checkout clean: staged and unstaged changes and untracked files go into one patch against the
current commit, kept in the change directory (`shelves/<repository>/`), so a shelf travels into
the archive and back with the change. Ignored files are never shelved. A name is optional. Above
50 MB of patch the dialog names the biggest files and asks once more — that much is usually build
output that should be ignored. Nothing is discarded until the shelf is written, and the checkout
is checked again just before: a file that changed in between stops the shelving with nothing lost.

Selecting a repository's name shows every uncommitted diff in it at once, staged first.

**Files** shows the change folder as one [tree](interface.md#trees): the plan, the workflow, the record, anything else kept
there, and each repository as a folder in it. The `.json` files at its top are the change's own records
and open read-only. A repository's folder itself stays where it is: it is not renamed, moved, copied or
deleted from here, while what is in it changes like any file. It lists what git would show: tracked files and untracked files that are not ignored, so
`node_modules`, build output and `.git` are left out. Files with uncommitted changes carry their
status letter, and folders that contain one carry a dot. The file on the right is marked in the tree,
with the folders opened to it, also when it was picked in **Git** or with **Go to file…**. Selecting a
file opens it on the right:

- An image (PNG, JPEG, GIF, WebP, BMP) is shown at most at its own size,
  with its dimensions underneath.
- A text file opens in the source editor, colored when its language is one the plan editor knows.
  It saves shortly after you stop typing, like the plan. A file that changed on disk since it was
  read, for example because an agent wrote it, is not overwritten: a banner offers **Take theirs** or
  **Keep mine**. A Markdown file can also be [read as a document](interface.md#reading-markdown).
- A binary file, a text file over 1 MB, or an image over 10 MB is described but not opened.

**Go to file…** finds a file anywhere in the change — the change folder and every
checkout, as the tree lists them — by a few characters of its name, typed in order: `rvfl`
finds `review/files.ts`. Matches in the file's own name and at the starts of words rank first.
Arrow keys move, and Enter opens the file.

The tree's toolbar makes a **New file** or **New folder** in the folder the cursor is in, and its
menu (right-click, or `Shift+F10`) renames, moves, copies, pastes and deletes. Something already there is never overwritten: the name field says so
and stays open. Git lists neither an empty folder nor what it ignores, so a new path git ignores is
made with a note that the tree will not show it. A copy keeps each file's mode and copies a
folder's links as links. Files are copied and moved between the change folder and a repository, and
between repositories, as within one: a file moved out of a repository shows there as deleted, and as
new where it went, to commit in each. A copy or a move that would leave a link pointing outside its repository or the change folder, at
the change's records or shelves, or at one of its repositories is refused and nothing is left of
it; neither carries a folder holding a repository of its own. The shelves open read-only.

An open file's **Rename…**, beside its path, renames or moves it within its root. In a checkout it
is a plain rename by default: git shows the old path deleted and the new one untracked until you
commit both. Tick **git mv** to rename the way `git mv` does, with the rename staged; git refuses a
path it does not track, in its own words. The change's `.json` records are neither renamed nor
made, and nothing is made in, copied into or moved into its shelves. In the change folder, the
shelves, a link to one of the change's repositories or checkouts, and a folder holding a checkout
stay where they are.

**Delete** (the tree's, or **Delete…** beside an open file's path) deletes a file or a folder
with everything in it. There is no trash, so it asks first, and names what git cannot bring back:
unstaged edits, untracked files, and ignored files, which the tree does not show. In the change
folder, which is not in git, that is everything. When those files change before you confirm,
nothing is deleted and Corvi says so; asked again, the question names what is at stake now.
A tracked file then shows as deleted, to commit like any other change. A link is deleted, never
what it points at. Not deleted from here: the change's `.json` records, its shelves (the Shelves
list deletes those), and a folder holding a checkout, a link to one of the change's repositories or
checkouts, or another repository.

A finished change's files are read-only: nothing is saved, made, renamed, copied or deleted. Paths
are confined to their root: nothing outside it, or inside `.git`, is read or written, even through
a symlink.

The **Shelves** list shows every shelf of the change; selecting one shows its patch. **Apply**
puts the work back on a clean checkout, with a three-way merge when the branch has moved since; a
clean application removes the shelf, and conflicts leave their markers and keep the shelf. A
checkout with uncommitted work is not applied over. **Delete** asks once more. A finished change's
shelves are listed but not applied or deleted; reopen the change first.

## Notes

The dashboard's **Notes** card saves shortly after typing stops, on blur, and when navigating
away. They are stored in `extensions/notes/notes.md` under the change directory, so they travel with
the archive.

## Azure DevOps

The change dashboard shows pipeline runs per repository. A pipeline's status follows its newest
run; older failures remain visible without keeping the whole pipeline red. Successful runs can
show an artifact version from their logs. Running builds show elapsed time against historical
duration. A repository's pipelines are the ones that build the GitHub repository its `origin`
remote names, in whichever folder they sit. A repository unknown to the configured pipelines,
or not on GitHub, does not produce a placeholder row.

The **Azure DevOps** page is independent of a change: rows are services, columns are environments.
It shows deployed versions and the latest deployment attempt. A failed latest attempt is visible
alongside the version that remains deployed. The table appears as soon as the services are known
and fills in row by row; a row that cannot be read says so in the row.

An environment holding a version older than the newest successful build of the build pipeline's
default branch is marked **New**; clicking it opens **Deploy…** on that build. Versions are ordered
by their date (`20260818.4`, `20261201_145352_119a132`), or otherwise by the build run that
produced them; when neither tells, no label is shown. `*-app` services have no build pipeline and
no label. While the newest build is still being read, the label's place shows a faint `…`; a `?`
there means it could not be read. Without a label, the version's tooltip says why: up to date,
newer than the default branch, or not comparable.

Configure organization/project globally or per workspace. Deployment conventions use:

```json
{
  "extensionSettings": {
    "azure-devops": {
      "pipeline": ["build-", "deploy-"],
      "versionParameter": "dockerTag",
      "environmentParameter": "environment",
      "environments": ["accept", "production"]
    }
  }
}
```

**Deploy…** reads recent versions when opened, with build, branch, completion time, and existing
environment placements. Parameter names can be learned from prior runs. When environments differ,
a promotion action can prefill the next deployment.

The dialog's **Pipeline version** runs the pipeline's own definition from a branch instead of its
default one — for a pipeline update, or a temporary parameter change that is never merged. It is
optional and reads `default branch` until **Change** is pressed, which lists the branches of the
repository the pipeline's YAML lives in. The deploy itself is the same either way: what is deployed
where is about the version, not about which definition deployed it.

A later environment can receive only a version successfully deployed to the preceding environment.
The server enforces this, not only the dialog.
