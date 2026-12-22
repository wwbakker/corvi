/** What of a user's own configuration names files of this machine, for a program that runs on
 * another with a copy of that configuration. */
import { asRecord } from "../transcripts.ts";

/** The files under the home directory a command names, however it spells the home. */
export const homeFilesIn = (command: string, home: string): readonly string[] =>
  command
    .split(/[\s"'=;|&()]+/)
    .filter((word) => ["~/", "$HOME/", "${HOME}/", `${home}/`].some((start) => word.startsWith(start)));

/** The MCP servers, by name in a configuration, whose command names a file under the home
 * directory: each as a person reads it. `command` is a program with `args`, or both in one list. */
export const localMcpServers = (servers: unknown, home: string): readonly string[] =>
  Object.entries(asRecord(servers) ?? {}).flatMap(([name, value]) => {
    const server = asRecord(value);
    if (server === undefined || server.enabled === false || server.disabled === true) return [];
    const words = [server.command, server.args]
      .flat()
      .filter((word): word is string => typeof word === "string");
    const [file] = homeFilesIn(words.join(" "), home);
    return file === undefined ? [] : [`the MCP server ${name}, which runs ${file}`];
  });
