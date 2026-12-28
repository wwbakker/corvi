# Contributing

## Setup

You need Git, [Bun](https://bun.sh), and what [building Corvi](docs/manual/install.md) asks for on your system.

```sh
bun run setup            # what the build and the tests need; safe to repeat
bun run sandbox:server   # a Corvi to try things with, with files of its own
bun run app:run          # the app from this checkout, with your own files
```

Do not use the installed app for testing. [AGENTS.md](AGENTS.md) holds the working rules, for people
as much as for agents: read it before making changes, and run its verification commands before
reporting completion. Include failures, skipped checks, and reproduction steps
in the report.

Internal interfaces can change. Request approval for changes to ownership or dependency rules.
Preserve user data unless a migration is explicitly agreed, keep the manual accurate for changed
behavior, and keep behavioral test coverage when the tests of replaced internals go.

## Reporting bugs

Describe what you did, expected, and observed. Include the relevant platform and screenshots for
UI issues. Redact credentials, customer data, and private repository details from logs.
