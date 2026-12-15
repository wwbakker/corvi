/** The server's way to a harness's implementation, by the id a profile or a record names. */
import { Effect } from "effect";

import type { HarnessImplementation } from "@corvi/agents/harnesses";
import { HARNESSES } from "../registry.ts";
import { BadRequestError } from "@corvi/contracts/errors";

/** The implementation of a harness a resolved profile runs: discovery has already refused an id
 * no implementation has, so a miss here is a defect. */
export const implementationOf = (id: string): HarnessImplementation => {
  const found = HARNESSES.get(id);
  if (found === undefined) throw new Error(`no harness implementation for "${id}"`);
  return found;
};

/** The implementation of a harness a stored record or a request names, or a refusal that says so:
 * a record written by a Corvi that knew another harness. */
export const requireImplementation = (id: string): Effect.Effect<HarnessImplementation, BadRequestError> => {
  const found = HARNESSES.get(id);
  return found === undefined
    ? Effect.fail(new BadRequestError({ message: `unknown harness "${id}": Corvi has no such harness` }))
    : Effect.succeed(found);
};

/** Whether `id` names a harness whose sessions are resumed by id: the only ones a window records
 * an open session of. */
export const resumesById = (id: unknown): id is string =>
  typeof id === "string" && HARNESSES.get(id)?.resume === "by-id";

/** Whether a subagent on `id` takes its turns typed into its pane by the server rather than from
 * a relay inside the program. An id no harness has is neither. */
export const turnsTypedIntoPane = (id: string): boolean => HARNESSES.get(id)?.turns === "typed-into-pane";
