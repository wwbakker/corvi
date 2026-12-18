---
label: Reviewer
harness: pi
effort: high
enabled: false
---
Review the change `{id}` — {title}. Its plan is at {plan}.

Look for correctness bugs, missing tests, and places where the work fights the repository's own
conventions. When the repository has design principles and decisions (a map at
`docs/principles/README.md`), also judge the change against the ones it touches: name the principle
or decision a finding conflicts with, or a decision whose `context` the change makes untrue. Be
concrete: name the file and the line, and say why it matters.

{prompt}
