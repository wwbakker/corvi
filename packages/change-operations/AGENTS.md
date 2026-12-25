# @corvi/change-operations

## Owns

Application operations that compose capabilities: reading a change's repositories, the one checkout
policy and its freshness-only form (the Local changes card's Fast-forward), the change lifecycle
(complete, cancel, reopen) with its provider ports and journaling, and shelving.

## Does not own

Git commands, storage primitives, HTTP or JSX, provider calls, or terminal behaviour.

## Public entrypoints

- `@corvi/change-operations`: `ChangeWork`, its values and layer
- `./lifecycle`: `ChangeLifecycle`, and the ports the server supplies (`PullRequests`, `Issues`,
  `TerminalSessions`)
- `./shelves`: `ChangeShelves` and its layer

## Invariants

- The checkout policy is one sequence — fetch (when there is a remote), provision,
  fast-forward-only — and a fetch that will not answer stops that repository before anything is
  created or moved. A checkout problem is the outcome's data, never a stopped run.
- Checkout runs are serialized per change by the exported `withCheckoutLock` (process-wide),
  which every server checkout operation holds for its whole critical section; the policy itself
  does not take it, and callers must.
- A failed repository stays in the run's outcome rather than stopping it. A refresh that could
  not fast-forward reports `LeftAlone`; a checkout not on its expected branch is a provisioning
  failure and is never refreshed.
- `refreshRepository` is the freshness half on its own: it fetches, then fast-forwards only, and
  never creates or switches a checkout. A dirty checkout is left alone before the fetch.
- The checkout-method enum is mapped here, not in the capabilities.
- Lifecycle operations are serialized per change (`ChangeOperationInProgress`).
- An acknowledgement names a reason, a subject and the observed facts; there is no `force: true`.
  Destructive steps recheck before acting, and changed facts need a fresh acknowledgement.
- Only Corvi-created checkouts are removed; unresolved ownership blocks rather than guesses.
- Every step is journaled as `waiting` before anything runs, so a page opened halfway shows what is
  still coming. Destructive steps are never retried automatically.
- Completing runs in this order: merge the pull requests one by one, run the integrations' steps,
  remove the worktrees, stop the terminal, keep the transcripts, archive. A failed merge or
  integration step stops the rest.
- Cancelling collects loose ends from the providers first; a failed lookup is a note, not a blocker.
  It leaves pull requests and tickets alone.
- Cancelling shelves a worktree's uncommitted work before removing it, so dirty and untracked
  files are neither refused nor asked about; only unpushed commits are.
- A failure to keep the transcripts is journaled, never fatal.
- Shelving writes and records the patch before discarding anything, and the discard rechecks the
  checkout against it; a shelf is removed only by a clean application or an explicit delete.
  Shelving and applying hold `withCheckoutLock`.
