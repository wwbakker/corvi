# Corvi

[![CI](https://github.com/wwbakker/corvi/actions/workflows/ci.yml/badge.svg)](https://github.com/wwbakker/corvi/actions/workflows/ci.yml)

**An agent-ready development environment for a change.** Corvi is a local dashboard for a
*change*: the work spanning one or more repositories, plus the worktrees, pull requests, tickets
and builds around it — and the terminals where you and your agents do the work. Everything is
read live from the vendors' own CLIs — and, for Jira, from its REST API — so Corvi owns no copy
of their data. The one secret it can hold is a Jira token you choose to type into the settings
page: kept in a file apart from your settings, masked in the interface, and readable only by you.

![A project in Corvi](docs/images/home.png)

A change begins as an **idea** — a title, a plan, and a conversation with an agent — and becomes
work when you start it: Corvi cuts a branch and worktree per repository and moves the ticket. Its
state lives in one directory per change (`~/corvi/changes/<id>/`), and the archive keeps the
finished ones.

## Install

Corvi runs on Apple silicon macOS, Linux (x64 and arm64), and Windows 10/11 (x64); Intel Macs are not supported. It is a
native app, written in [Blood](https://github.com/anomalyco/blood) and built on your computer, for which it needs
Git, [Bun](https://bun.sh) and Clang, and on Linux and Windows [some libraries](docs/manual/install.md#requirements). It uses
`gh` and `az` for those integrations.

```bash
git clone https://github.com/wwbakker/corvi.git
cd corvi
bun run app:install
```

`app:install` puts a real window on your machine — `~/Applications/Corvi.app` on macOS; a desktop
entry, an icon and a `corvi` launcher on Linux; programs and a `corvi.cmd` launcher under
`%LOCALAPPDATA%\corvi` on Windows — that starts its own server on a fresh port and stops it when the window closes.
Your terminals go on without it.

There is no account and no cloud: Corvi is your machine, your CLIs and your credentials. Paths and integrations are
in its settings, and [the manual](docs/manual/install.md) has the details.

Corvi can also run across more than one machine. An off-by-default external listener, published
on your tailnet with `tailscale serve` and authenticated with paired-device tokens, lets another
client reach this server; and a workspace can be *remote*, so one Corvi shows its own work and
another machine's side by side. See [remote access](docs/manual/install.md#remote-access) and
[workspaces](docs/manual/configuration.md#workspaces).

### Agent extensions

The terminals show what an agent is doing — working or waiting, its session name, its last
answer — through a small reporter inside it. pi and Claude Code get theirs in every Corvi terminal
with nothing to install. opencode and agy (the Antigravity CLI) need a link in their own plugin
folder:

```bash
bun run extension:install:opencode
bun run extension:install:antigravity
```

See
[the terminals manual](docs/manual/terminals.md#agent-status-and-the-reporter-protocol).

## Documentation

- [Installing and running](docs/manual/install.md) — requirements, the app, Linux, updating, uninstalling.
- [Windows guide](windows-guide.md) — prerequisites and `bun run app:install` on Windows.
- [Configuration](docs/manual/configuration.md) — the config file, environment variables,
  settings, workspaces.
- [Changes](docs/manual/changes.md) — ideas, repositories, worktrees, states, completing.
- [The interface](docs/manual/interface.md) and [terminals](docs/manual/terminals.md).
- [Subagents](docs/manual/subagents.md) — delegating work to another agent.
- [Integrations](docs/manual/integrations.md) — Jira, Azure DevOps, GitHub, review.
- [Architecture](docs/guides/architecture.md), [API design](docs/guides/api-design.md), and the
  other [contributor guides](docs/README.md).

## Development

```bash
bun run setup             # what the build and the tests need
bun run sandbox:server    # a Corvi with files of its own, to try things
bun run test              # every test, with files of its own
bun run typecheck && bun run lint
```

[`CONTRIBUTING.md`](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md) hold the working rules;
[`docs/`](docs/README.md) explains how the documentation is split.

## License

MIT — see [`LICENSE`](LICENSE).
