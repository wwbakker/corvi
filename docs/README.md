# Documentation

## For contributors and agents

Start with [AGENTS.md](../AGENTS.md).

| Guide | Owns |
| --- | --- |
| [Architecture](guides/architecture.md) | Package responsibilities, dependency direction, runtime and UI composition |
| [Terminal](guides/terminal-architecture.md) | The pty host, the window registry, the server-owned screen, the status channel, subagents and the power monitor |
| [API design](guides/api-design.md) | Public capabilities, schemas, errors, review checklist |
| [Effect conventions](guides/effect-conventions.md) | Service construction, execution, state and resource ownership |
| [Style](guides/style.md) | Naming, typing, module organization, comments |
| [Testing](guides/testing.md) | Verification, fixtures, process safety, and looking at the interface |
| [Principles and decisions](principles/README.md) | Why the rules are what they are |

## For users

- [Installing and running](manual/install.md)
- [Configuration and workspaces](manual/configuration.md)
- [Changes and worktrees](manual/changes.md)
- [Interface](manual/interface.md)
- [Terminals](manual/terminals.md)
- [Subagents](manual/subagents.md)
- [Integrations and included features](manual/integrations.md)

## Maintaining documentation

- **Guides** are the current rules. Each rule has one authoritative home.
- **Principles and decisions** (`docs/principles/`) record why: a `*.principle.md` is a root value,
  a `*.decision.md` a current choice with what it follows from (`from`, each with `because`), the
  `context` it was made in where that matters, and a short rationale, not a transcript. Owner approval is required to
  change architectural policy; update the relevant guide in the same change, and run
  `bun run principles` to refresh the map.
- **Plans** contain unfinished work and explicit decision gates. Delete them when complete, after
  moving any lasting rule to its guide. Git retains history; do not archive it here.
- **Manuals** describe the product as it is now, for someone using it: not internal modules, and not
  how it used to be. Update them when behavior changes.
- **Package `AGENTS.md` files** hold what is true of one package.
- **Code comments** explain contracts and non-obvious constraints, not the history of the code.

Link only to files that exist, and check links when moving or deleting documentation.
