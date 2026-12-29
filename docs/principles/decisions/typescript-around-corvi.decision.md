---
summary: "Builds, installers, scripts and the tests from the outside are TypeScript on Bun; nothing of an installed Corvi needs them."
from:
  - id: corvi-in-blood
    because: "What builds Corvi cannot be built by it, and what tests it from the outside should not share its mistakes."
  - id: simplicity
    because: "They existed, they work, and a test of HTTP and files is short in it."
context: >
  An installed Corvi updates itself by running the installer of the new version, so that has to go on in what the old version
  can start.
reviewed: 2026-12-28
---

An installer in `sh` would save the user installing Bun. Until somebody wants Corvi without it, one language for all of
this is simpler.
