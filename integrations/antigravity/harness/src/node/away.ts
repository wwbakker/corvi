/** agy's state for another machine. No variable moves it, but a flag does (`--gemini_dir`, in agy
 * 1.6.1; its help does not list it), which `agy` in the pane is given by a script of that name. */
import { cp, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import { shellWord, type AwaySessions, type AwayState } from "@corvi/agents/harnesses";
import { attempt, isMissing, localMcpServers } from "@corvi/agents/node";
import { asRecord } from "@corvi/agents/transcripts";

/** Where agy keeps its own part, under its directory. */
const CLI = "antigravity-cli";

/** The real `agy`, on `dir`. It takes itself for one in an SSH session: otherwise it would look
 * in that machine's keyring first, and run with the login of whoever is logged in there. */
const agyOn = (dir: string): string => `#!/bin/sh
own=\${0%/*}
set -f
IFS=:
for one in $PATH; do
  if [ "$one" != "$own" ] && [ -f "$one/agy" ] && [ -x "$one/agy" ]; then
    unset IFS
    SSH_TTY=\${SSH_TTY:-/dev/null}
    export SSH_TTY
    exec "$one/agy" --gemini_dir=${shellWord(dir)} "$@"
  fi
done
echo "agy is not installed on this machine" >&2
exit 127
`;

/** A conversation works in the directory it began in, wherever it is continued: agy 1.6.1, given
 * one that was moved, ran its commands in the old directory and made that anew to write a file.
 * So none goes to the other machine. All that were begun there come back as history: the files,
 * to be opened by id, and never as the one `--continue` goes on with here. */
const conversationsBack: AwaySessions["back"] = ({ from, to }) =>
  attempt("could not bring agy's conversations back", async () => {
    const files = await readdir(join(from.root, "conversations")).catch((cause: unknown) => {
      if (isMissing(cause)) return [];
      throw cause;
    });
    // Only what is an id: a name such as `...db` would lead out of the directories they are in.
    const ids = files.flatMap((name) => /^([A-Za-z0-9-]+)\.db$/.exec(name)?.[1] ?? []);
    for (const id of ids) {
      const database = join("conversations", `${id}.db`);
      // With what SQLite has not yet written into the database, and what agy keeps beside it.
      for (const name of [database, `${database}-wal`, join("brain", id)]) {
        if ((await stat(join(from.root, name)).catch(() => undefined)) === undefined) continue;
        await mkdir(dirname(join(to.root, name)), { recursive: true });
        await cp(join(from.root, name), join(to.root, name), { recursive: true, preserveTimestamps: true });
      }
    }
    return ids.length;
  });

/** agy's MCP servers that run a file of this home directory; none when the file cannot be read. */
const localServers = async (gemini: string, home: string): Promise<readonly string[]> => {
  try {
    const config: unknown = JSON.parse(await readFile(join(gemini, "config", "mcp_config.json"), "utf8"));
    return localMcpServers(asRecord(config)?.mcpServers, home);
  } catch {
    return [];
  }
};

export const antigravityStateAway = (home: string): Effect.Effect<AwayState> =>
  Effect.map(
    Effect.promise(() => localServers(join(home, ".gemini"), home)),
    (servers) => stateOf(join(home, ".gemini"), servers),
  );

const stateOf = (gemini: string, servers: readonly string[]): AwayState => {
  return {
    carried: [
      ...["settings.json", "GEMINI.md", "skills", join(CLI, "settings.json")].map((name) => ({
        from: join(gemini, name),
        as: name,
      })),
      // Its projects are this machine's directories; Corvi's plugin is that machine's own.
      { from: join(gemini, "config"), as: "config", except: ["projects", join("plugins", "corvi")] },
      {
        from: join(gemini, CLI, "antigravity-oauth-token"),
        as: `${CLI}/antigravity-oauth-token`,
        follows: true,
        keptApart: true,
      },
    ],
    variables: () => ({}),
    programs: (dir) => ({ agy: agyOn(dir) }),
    extension: { as: "config/plugins/corvi", source: "integrations/antigravity/plugin" },
    // Used when the settings, which go, name Gemini as the provider.
    credentials: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GEMINI_BASE_URL"],
    sessions: { kind: "files", root: join(gemini, CLI), as: CLI, back: conversationsBack },
    notCarried: [
      "its earlier conversations, which agy goes on with only in the directory they began in",
      ...servers,
    ],
  };
};
