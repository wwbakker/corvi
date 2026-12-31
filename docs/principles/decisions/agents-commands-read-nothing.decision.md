---
summary: "A command that Claude Code runs in a Corvi pane gets an empty stdin and the real `ls`, by a hook of Corvi's plugin."
from:
  - id: native-agent-based-development
    because: "A command that waits for input that nobody gives looks to an agent like slow work, and an `ls` that prints nothing like an empty folder."
  - id: simplicity
    because: "Two lines that run before every command mend each of them; an instruction costs every session, and can be forgotten."
context: >
  Claude Code (2.1.358) runs commands with the user's aliases, and gives one with a heredoc a socket as its stdin that never
  ends. eza (0.23.5), often the alias of `ls`, reads its paths from a stdin that is no terminal when it is given none. A
  `SessionStart` hook can add shell code that runs before each command (`CLAUDE_ENV_FILE`).
reviewed: 2026-12-31
---

It is `integrations/claude/bin/shell-env`. Only the alias of `ls` goes: it is typed by habit, for what the real one does. The
other aliases of the user may be what an agent was told to use.
