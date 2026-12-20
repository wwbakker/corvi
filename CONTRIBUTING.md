# Contributing

## Setup

Use Node 24+, Bun and Git.

```sh
bun run setup   # dependencies, Playwright's Chromium and the Electron binary; safe to repeat
bun run dev     # http://127.0.0.1:4000
```

Do not use the installed app for testing. [AGENTS.md](AGENTS.md) holds the working rules, for people
as much as for agents: read it before making changes, and run its verification commands before
reporting completion. Include failures, skipped platform or browser checks, and reproduction steps
in the report.

Internal interfaces can change. Request approval for changes to ownership or dependency rules.
Preserve user data unless a migration is explicitly agreed, keep the manual accurate for changed
behavior, and keep behavioral test coverage when the tests of replaced internals go.

## Reporting bugs

Describe what you did, expected, and observed. Include the relevant platform and screenshots for
UI issues. Redact credentials, customer data, and private repository details from logs.
