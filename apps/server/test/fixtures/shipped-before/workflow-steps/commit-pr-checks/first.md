---
label: Commit, PR, checks
kind: agent
phase: Verification
---
Commit the work in each checkout ({repos}) with a message that says what changed and why, push the
branch ({branch}), and open a pull request (or update the open one) describing the change.

Then watch the pull request's checks. When one fails, read why, fix it, push, and watch again.

This step is done when the pull request is open and every check passes.
