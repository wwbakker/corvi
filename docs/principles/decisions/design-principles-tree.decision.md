---
summary: "Design choices trace back to a few root principles in `*.principle.md` and `*.decision.md` files, each saying what it follows from, why, and, where it matters, what was true when it was made."
from:
  - id: native-agent-based-development
    because: "Agents reason from the map and the relevant cards instead of guessing or asking the user each time."
  - id: local-reasoning
    because: "A card says why a choice was made and, where it matters, in what context, so a reader can judge it without its history."
  - id: typed-configuration-files
    because: "Principles and decisions are two more typed files: discovered, referenced, renamed and edited like the others."
context: >
  Guidance had been spread over AGENTS.md, guides, decision records, review prompts and unwritten
  conventions, mostly saying what the rules are without why.
reviewed: 2026-12-18
---

Three levels: the generated [map](../README.md) (one line per node), the cards (summary, `from` with `because`, an optional `context`, a short trade-off), and the guides and code the cards link to. `bun run principles --check` keeps the tree whole and the map current.

`context` is optional: a choice that follows from its parents alone has none, and a required one would be filled with words that say nothing. Only a node with a context is due a review.

## Trade-off

A rule's reason now has a home of its own, beside the guide that states the rule: a guide change may need its card updated too.
