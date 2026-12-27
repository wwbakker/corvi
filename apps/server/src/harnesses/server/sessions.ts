/** The sessions a harness window can resume. */
import { Effect } from "effect";

import { AgentTranscripts } from "@corvi/agents/transcripts";
import { InternalError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type { HarnessSessionDto } from "@corvi/contracts/transcripts";

import { agentTranscriptsLayer } from "../../change/lifecycle-layer.ts";

/** The sessions agents ran in `root` or below it, without those of the directories in `exclude`. */
export const sessionsUnder = (
  root: string,
  exclude: readonly string[] = [],
): Effect.Effect<readonly HarnessSessionDto[], InternalError> =>
  Effect.flatMap(AgentTranscripts, (transcripts) =>
    transcripts.sessions({
      from: AbsolutePath.make(root),
      exclude: exclude.map((path) => AbsolutePath.make(path)),
    }),
  ).pipe(
    Effect.mapError((error) => new InternalError({ message: error.message })),
    Effect.provide(agentTranscriptsLayer),
  );
