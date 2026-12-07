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
2. Push the branch, and open a pull request in each checkout, or update the one already open.
   Follow the repository's pull request template if it has one; otherwise say what changed, why,
   and how it was verified.
3. Watch the pull requests' checks until they finish. When one fails, read its log:
   - caused by the change: fix it, push, and watch again;
   - clearly unrelated (the runner, the network, a test known to be flaky): re-run it once, and
     record it as a flake in its pull request. If it fails again, treat it as caused by the
     change.
4. Do not merge a pull request.

This step is done when every pull request is open and every check passes. Finish with a note that
gives each pull request's link and any check you re-ran as a flake.
