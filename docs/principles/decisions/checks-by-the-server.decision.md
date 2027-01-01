---
summary: "An agent waits for the checks of its pull requests at the server, which asks GitHub once for everybody and goes by the runs of a commit, not by its list of checks."
from:
  - id: native-agent-based-development
    because: "Agents spent hours a week in waits of their own making, and each had to know which answers of GitHub not to believe."
  - id: simplicity
    because: "What GitHub's answers mean is known in one place, where it is tested, and not in the instructions of a step."
  - id: local-reasoning
    because: "An answer says in one word how a pull request stands, and what could not be found out is never taken for passed."
context: >
  On 2027-01-01 `gh event listen` could tell that a check suite ended, as a preview, for github.com only, with a limit on
  subscriptions, and not that a job failed while others still ran. GitHub allowed 5,000 requests an hour.
reviewed: 2027-01-01
---

A run that is over is believed when the list still shows one of its jobs as going on. A job that never got a runner tested nothing,
so it is neither failed nor passed. Nothing has passed while the pull request conflicts, as GitHub runs no workflow for it then, nor in
the first half minute of its runs, when some can still be missing.

The server looks every 15 seconds, and every minute once half of the hour's requests are gone: the other half is for the user.
When events tell of single jobs, and everywhere, they can take the place of looking.
