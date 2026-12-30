---
summary: "Speech becomes text on the user's computer, live, with a small Whisper program of Corvi's own that is set up when the user asks."
from:
  - id: joy-and-craft
    because: "The words appear while the user speaks, so they see at once whether they are understood, which a dictation tool that answers at the end does not give."
context: >
  whisper.cpp has no ready-made program that reads sound from a pipe and answers while it comes in.
  Building it needs CMake and minutes of compiling, which Corvi needs for nothing else.
reviewed: 2026-12-30
---

| Decision | Reason and boundary |
| --- | --- |
| The computer listens, not the phone | A phone's own recogniser sends speech to its maker or knows few technical words, and a computer runs a better model. The sound goes where the terminal's text goes already. |
| `apps/server/speech` is a program of its own, which the server starts for each dictation | A crash in native code does not take the server along, and no memory is held between dictations. The first words come after about a second all the same. |
| The server builds it when the user asks, in Settings or on the phone; `bun run voice:setup` does the same | Corvi installs without CMake. A computer without it is told what is missing, and Corvi installs no system packages. |
| A setup that is cut off is not resumed by itself | It ends with the server, and nothing half is put in place. Building and downloading start only when somebody asks. |
| Spoken text is put at the cursor and never sent | Recognition makes mistakes, and in a terminal Enter runs them. |
| Only what surrounds whisper.cpp is ours, in Blood | whisper.cpp itself stays C++, pinned to a commit and compiled on the computer that runs it. |
