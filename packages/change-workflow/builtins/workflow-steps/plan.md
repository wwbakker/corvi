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

When the approach names something inside a dependency (a private field, an internal function, an
option or an export), find it in the installed source before writing it down, and say in the plan
where you found it. Install the dependencies first if the checkout has none. Do not name it from
memory.

This step is done when the plan says how the change will be made and nothing in it is still a
question: each one is answered, or asked through the inbox with the recommendation the plan follows.
