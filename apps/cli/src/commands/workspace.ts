/** `corvi workspace` command group: list configured local and remote workspaces. */
import type { CorviClient } from "@corvi/client";
import type { ParsedArgs } from "../args.ts";
import { CliFailure, EXIT } from "../errors.ts";
import { emit, type Io } from "./shared.ts";

export const workspaceCommand = async (
  client: CorviClient,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<void> => {
  const command = args.positionals[1];
  if (command !== "list") {
    throw new CliFailure(
      command === undefined ? "workspace needs a command: list" : `unknown workspace command: ${command}`,
      EXIT.usage,
    );
  }
  const result = await client.workspaces.list();
  emit(io, json, {
    value: result.workspaces,
    human: (value) =>
      value
        .map((ws) => `${ws.id}\t${ws.name}\t${ws.remote ? `remote (${ws.remote.url})` : "local"}`)
        .join("\n"),
  });
};
