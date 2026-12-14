/**
 * What a failed operation or listing says: a provider's typed failure in its own words, or, for a
 * defect (a provider that threw), a plain sentence. An interruption alone says nothing.
 */
import { Cause, Option } from "effect";
import { errorMessage, type FileBrowserError } from "./provider.ts";

export const causeMessage = (cause: Cause.Cause<FileBrowserError>): string | null => {
  if (Cause.hasInterruptsOnly(cause)) return null;
  const error = Cause.findErrorOption(cause);
  return Option.isSome(error) ? errorMessage(error.value) : "Something went wrong in the file provider.";
};
