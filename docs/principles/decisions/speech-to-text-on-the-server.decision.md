---
summary: "Speech becomes text on the user's computer, live, with a small Whisper program of Corvi's own that is set up separately."
from:
  - id: joy-and-craft
    because: "The words appear while the user speaks, so they see at once whether they are understood, which a dictation tool that answers at the end does not give."
context: >
  whisper.cpp has no ready-made program that reads sound from a pipe and answers while it comes in.
  Building it needs CMake and minutes of compiling, which Corvi needs for nothing else.
reviewed: 2026-12-28
---

| Decision | Reason and boundary |
| --- | --- |
| The computer listens, not the phone | A phone's own recogniser sends speech to its maker or knows few technical words, and a computer runs a better model. The sound goes where the terminal's text goes already. |
| `apps/server-blood/speech` is a program of its own, which the server starts for each dictation | A crash in native code does not take the server along, and no memory is held between dictations. The first words come after about a second all the same. |
| `bun run voice:setup` builds it, and nothing else needs it | Corvi installs without CMake. A phone that asks for voice before then is told what to run. |
| Spoken text is put at the cursor and never sent | Recognition makes mistakes, and in a terminal Enter runs them. |
| Only what surrounds whisper.cpp is ours, in Blood | whisper.cpp itself stays C++, pinned to a commit and compiled on the computer that runs it. |
