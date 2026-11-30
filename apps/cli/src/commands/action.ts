/** `corvi action` command group: list, run. */
import type { CorviClient } from "@corvi/client";
import { stringFlag, type ParsedArgs } from "../args.ts";
import { CliFailure, EXIT } from "../errors.ts";
import { emit, requireChange, type Io } from "./shared.ts";

export const actionCommand = async (
  client: CorviClient,
  changeId: string | undefined,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<void> => {
  const [command, ...rest] = args.positionals.slice(1);
  const id = requireChange(changeId);
  switch (command) {
    case "list": {
      const actions = await client.actions.list(id);
      emit(io, json, {
        value: actions,
        human: (value) => value.map((action) => `${action.key}\t${action.label}`).join("\n"),
      });
      return;
    }
    case "run": {
      const key = rest[0];
      if (key === undefined) throw new CliFailure("action run needs a key", EXIT.usage);
      const window = stringFlag(args, "window");
      const result = await client.actions.run(id, key, window);
      emit(io, json, {
        value: result,
        human: () =>
          `ran ${key}${result.window ? ` in ${result.window}` : ""}${result.submitted ? "" : " (not submitted)"}`,
      });
      return;
    }
    default:
      throw new CliFailure(
        command === undefined ? "action needs a command: list, run" : `unknown action command: ${command}`,
        EXIT.usage,
      );
  }
};
