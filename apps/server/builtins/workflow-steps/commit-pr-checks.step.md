---
label: Commit, PR, checks
kind: agent
color: purple
---
Commit, push and open a pull request for the work in each checkout ({repos}), then see its checks
through. A repository that Corvi merges on this computer (this step says so above) only gets step 1: it
has no pull request and no CI.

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
3. Wait for the checks. On GitHub, call `await` of Corvi's `checks` tool (`corvi checks await` in a shell)
   after every push, and again when it answers that the time is up. It looks at the commit that was
   pushed and says of each pull request how it stands; do not watch or poll the checks with `gh` beside
   it. Anywhere else, watch the pull request's own checks there, with a limit on each wait. What to do
   about what it says:
   - passed: see that the repository's own CI is among what it says was green. A code scanner alone
     is not the CI passing: find out why the CI did not run. Otherwise this pull request is done;
   - conflicts: merge the default branch, resolve, push, and wait again. Nothing ran for it, so a
     check that is green there says nothing;
   - no check began: find out why the repository's CI does not run for this pull request. That is
     not passing;
   - a job never started: it got no runner, so it is no test result and says nothing about the
     change. Re-run it, up to three times for that job; these re-runs are not the one a flake gets.
     Record them in its pull request. When it still has not started after three, ask the user
     whether to keep re-running, as a question to wait for (`wait` on the question), and stop;
   - a job failed: read its log, with the command that the answer gives. Caused by the change: fix it, push,
     and wait again. Clearly unrelated (the runner, the network, a test known to be flaky): re-run it
     once, and record it as a flake in its pull request. If it fails again, treat it as caused by
     the change;
   - not known: GitHub could not be asked. Solve what it says, or wait again.

   A job can only run again once its whole run is over: wait for that with `all` (`--all` in a shell).
4. When all have passed, go on at once: the default branch can move, and a pull request that
   conflicts by then needs its checks again.
5. Do not merge a pull request.

This step is done when every pull request is open, can be merged, and every check of the
repository's CI passes. Finish with a note that gives each pull request's link, any check you
re-ran as a flake, and any job you re-ran because it never started.
