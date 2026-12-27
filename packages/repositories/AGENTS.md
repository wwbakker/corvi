# @corvi/repositories

## Owns

Checkout work on concrete locations: inspecting a checkout, assessing whether removing it would
destroy anything, provisioning one (a linked worktree, a clone that is a repository of its own, or the source
checkout in place, with base selection), fast-forwarding one, removing one, capturing, discarding and applying its
uncommitted work as a patch, and the review tab's git work: its local changes and their diffs,
committing exactly the chosen paths, and pushing its branch. Keeping a directory's history with nobody
there: making it a repository and committing all of it. The Git port and its real adapter, including the status,
upstream, and integration facts the safety rules rest on.

## Does not own

Change records or repository links, checkout-method policy, change-directory selection, dashboard
presentation, or safety assessment for deletion.

## Public entrypoints

- `@corvi/repositories`: the `Repositories` capability, platform-free
- `./git`: the Git adapter port; `./node`: the real Git and process layers

## Invariants

- Absence is a value (`{ _tag: "Missing" }`); a failed read is an error, never absence.
- Commands run through the `Command` port without a shell; exit codes are data. A host's
  `Command` may trim output (the app's Shell does), so parsers never depend on leading whitespace.
- "The base" is the default branch (`origin/<default>`, else a local `main`/`master`), and a proof
  is ancestry, patch equivalence, or a simulated merge that changes nothing. The app's removal
  checks (completion menu, repository editor) read `assessRemoval` too, so there is one rule.
- The adapter never deletes a checkout; `removeWorktree` exists for completion workflows, and the
  lifecycle workflow calls it only for Corvi-created checkouts after a fresh `assessRemoval`.
- A clone (`provisionClone`) borrows nothing from its source: its own objects, the source's
  remotes with the refs the source had, the source's settings and `info/exclude`, and the source
  itself as the remote `source` (as `origin` when the source has no remote). Its branch follows the
  rules a worktree's does, read from the source. It writes its source down (`corvi.source`).
- A change names its base and target as the source repository has them. `checkoutRef` gives the
  name a checkout has for one: the same in a worktree, and in a clone the source's own branch under
  the clone's remote for the source. `fetchCloneSource` brings those up to date, from disk.
- `removeClone` checks that it was handed the top of a repository `provisionClone` made before it
  does anything, deletes only that, and only after every
  local branch of it is in the source: under its own name when the source's branch can take it,
  else under `corvi-kept/`. A clone whose source is gone is refused, not deleted.
- `assessRemoval` refuses uncommitted changes to tracked files outright, acknowledges untracked
  files (their facts fingerprint the path list) and commits the base cannot prove landed, and names
  the paths it found; an unreadable upstream comparison is not zero ahead.
- `removeBranchIfIntegrated` deletes a branch only when the base proves its content landed, reports
  it kept otherwise (including a refused deletion), and never fails after the removal happened.
- Provisioning an in-place checkout leaves a dirty one exactly as it is (`skipped-dirty`); a missing
  branch is created from `base` or the repository default and never tracks it. Provisioning itself
  never fetches — the checkout policy fetches first, so freshness has one implementation.
- `captureWork` writes a binary-safe patch against HEAD — staged, unstaged and untracked files,
  never ignored ones — with git writing the file itself, and touches neither the index nor the
  files. `discardWork` rechecks that the checkout holds exactly that patch (same paths, reverse
  applies) before resetting tracked files and deleting only the captured untracked files.
  `applyWork` refuses a checkout with uncommitted work and falls back to a three-way merge; a
  clean application comes back unstaged. Where the patch lives is the caller's business.
- `commitEverything` commits all of a repository that is exactly the directory it was handed, never one
  above it, with the author it is given. It leaves a repository with a merge or a rebase in progress alone,
  and one with a new file over the size it is told: a history keeps what it was given once. It never pushes.
- `fastForwardBranch` is the only way a checkout moves forward: fast-forward exactly, `LeftAlone`
  with git's own reason otherwise — never a reset, never a rebase. A dirty checkout git refuses
  to clobber is `LeftAlone`; a clean one that could have moved and did not is an error.
