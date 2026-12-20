---
label: Commit, PR, checks
kind: agent
phase: Verification
---
Commit, push and open a pull request for the work in each checkout ({repos}), then see its checks
through.

1. Commit on the change's branch ({branch}), never on the default branch. Follow the repository's
   own conventions for commit messages (its guides, and the style of `git log`), and add any
   trailer your harness asks for, such as a co-author line. Say what changed and why.
2. Bring the branch up to date with the default branch, then push it and open a pull request in
   each checkout, or update the one already open. A branch that was already pushed is updated by
   merging the default branch and a plain push, not by a rebase and a force push. Follow the
   repository's pull request template if it has one; otherwise say what changed, why, and how it
   was verified. On GitHub, `gh pr create` prints the pull request's link on stdout, and on an
   open pull request `gh` adds a multi-line `gh event listen` hint on stderr that cannot be
   turned off: read the link from stdout (or `gh pr view --json url -q .url`), not from a `tail`
   of both streams.
3. Before you watch the checks, confirm they can run: the pull request merges (on GitHub,
   `gh pr view --json mergeable` answers `MERGEABLE`) and the repository's own CI started for the
   head commit. A pull request that conflicts with the default branch starts no CI, and its checks
   then list only what runs without a merge, such as a code scanner: that passing is not the
   checks passing. Merge the default branch, resolve, push, and look again.
4. Watch the pull requests' checks until they finish, with a limit on each wait. When one stays
   pending long after the others, look at its run itself (on GitHub,
   `gh run view <id> --json status,conclusion`): the list can show a finished job as in progress, and
   `gh pr checks --watch` then never ends. The run's conclusion counts. When a check fails, read its
   log:
   - never started (no runner took the job, and it was cancelled or timed out before a step ran:
     on GitHub, `gh run view <id> --json jobs` shows it with no steps, and the log says something
     like "The job was not acquired by Runner"): it is no test result, and says nothing about the
     change. Re-run it, up to three times for that job; these re-runs are not the one a flake
     gets. Record them in its pull request. When it still has not started after three, ask the user
     whether to keep re-running, as a question to wait for (`wait` on the question), and stop;
   - caused by the change: fix it, push, and watch again;
   - clearly unrelated (the runner, the network, a test known to be flaky): re-run it once, and
     record it as a flake in its pull request. If it fails again, treat it as caused by the
     change.

   When the checks have passed, ask once more whether the pull request merges: the default branch can
   move while they run. When it conflicts now, merge the default branch, resolve, push, and watch
   the new commit's checks.
5. Do not merge a pull request.

This step is done when every pull request is open, can be merged, and every check of the
repository's CI passes. Finish with a note that gives each pull request's link, any check you
re-ran as a flake, and any job you re-ran because it never started.
