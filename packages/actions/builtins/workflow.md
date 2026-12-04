---
label: Follow the workflow
kind: prompt
target: agent
start: pi
submit: false
---
This change ({id}, "{title}") follows a Corvi workflow. Read the whole workflow once with `workflow show`: its own instructions apply to every step. Then read the step you are at with `workflow step`, and do it. When it is done, finish it with `workflow done` and read the next one with `workflow step`; keep going until the workflow halts, reaches a user step, or ends. These are the Corvi MCP `workflow` tool's operations, and `corvi workflow …` in a shell.
