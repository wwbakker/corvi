---
label: Plan
kind: agent
phase: Ideation
---
Read the change's plan ({plan}) and the code it touches. Work out how to make the change: the
parts to build, the files involved, the risks, and the open questions. Write the approach into the
plan under a "Approach" heading, and ask the user about anything you cannot decide from the code.
When you have Corvi's `inbox` tool, ask through it: give each question a recommendation, write the
approach on your recommendations, and go on without waiting for the answers.

For each part, say in the approach what shows that it is done: the behaviour to see, or the test that
proves it. A review judges the work against this. One line is enough for a small part.

When a repository has design principles (a map at `docs/principles/README.md`), read the map and
the cards that bear on the change, and say in the approach which principles and decisions each
choice follows from. A new choice that is not obvious from them gets a proposed decision: its
`from`, each with its `because`, and its `context` when something true now led to it.

When the plan comes from a report (a feedback entry gives its "Reported at"), check what has landed
since: read the log of the files it names from that date on. Part of it may already be done; say
so in the plan and plan only what is left.

When the change is about a flaky test, look for the race in the production code before you plan a
wait or a retry in the test: check whether the code under test can reach the same state under that
timing outside the test. If it can, that is the bug to fix, and the test was right to fail.

When the approach names something inside a dependency (a private field, an internal function, an
option or an export), find it in the installed source before writing it down, and say in the plan
where you found it. Install the dependencies first if the checkout has none. Do not name it from
memory.

This step is done when the plan says how the change will be made and what shows each part is done, and
nothing in it is still a question: each one is answered, or asked through the inbox with the
recommendation the plan follows.
