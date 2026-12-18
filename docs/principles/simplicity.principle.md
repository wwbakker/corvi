---
summary: Simpler systems are easier to understand, have fewer bugs, compose better, and are a joy to work on — this wins when principles trade off.
priority: 1
context: >
  Corvi is built by a small team with agents doing much of the writing. Every concept added is one
  more thing a human or an agent must hold in mind, so complexity is what limits how fast Corvi can
  change.
reviewed: 2026-12-18
---

Simplicity is the primary value: a simpler system has fewer places for bugs to hide, feels elegant, and is easier to reason about and to compose.

## Generality, not over-abstraction

Good generality serves simplicity: one clean abstraction in place of four slightly different implementations makes the whole simpler. Speculative generality — an abstraction for a case nobody has yet — makes it less simple.

## The enemy is conservatism

Do not patch a bug locally or bolt a feature on when stepping back and rethinking the design gives a simpler, better solution for the current context.
