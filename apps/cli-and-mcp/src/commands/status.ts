/** `corvi status` command group: working, waiting, clear. */
import type { CorviClient } from "@corvi/client";
import { stringFlag, type ParsedArgs } from "../args.ts";
import { CliFailure, EXIT } from "../errors.ts";
import { emit, type Io } from "./shared.ts";

export const statusCommand = async (
  client: CorviClient,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<void> => {
  const status = args.positionals[1];
  if (status !== "working" && status !== "waiting" && status !== "clear") {
    throw new CliFailure("status needs working, waiting or clear", EXIT.usage);
  }
  const sessionId = process.env.CORVI_SESSION_ID;
  const rawIncarnation = process.env.CORVI_SESSION_INCARNATION;
  const incarnation = rawIncarnation === undefined ? NaN : Number(rawIncarnation);
  if (sessionId === undefined || sessionId === "" || !Number.isInteger(incarnation) || incarnation < 0) {
    throw new CliFailure(
      "no Corvi session: CORVI_SESSION_ID and CORVI_SESSION_INCARNATION are not set (run this inside a Corvi terminal)",
      EXIT.failure,
    );
  }
  const name = stringFlag(args, "name");
  const sessionName = stringFlag(args, "session-name");
  const message = stringFlag(args, "message");
  await client.terminals.setStatus({
    sessionId,
    incarnation,
    status,
    ...(name === undefined ? {} : { name }),
    ...(sessionName === undefined ? {} : { sessionName }),
    ...(message === undefined ? {} : { message }),
  });
  emit(io, json, { value: { ok: true, status }, human: () => `status ${status}` });
};
