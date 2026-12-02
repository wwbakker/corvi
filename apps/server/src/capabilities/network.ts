/** What a failed outbound connection tells us, in the terms a user can act on.
 *
 * `fetch` reports every transport failure as the same `TypeError: fetch failed`, so the message
 * says nothing; the useful part is the socket `code` on its cause. Two of those codes name a
 * different remedy each — the name did not resolve, or the address answered "nothing here" — and
 * telling them apart is the difference between "your tailnet DNS is off", "the remote is asleep"
 * and "the remote stopped publishing that port". Everything else stays `other` rather than
 * guessing at a cause.
 */

export type ConnectFailure = "refused" | "notFound" | "other";

/** The codes worth naming. `EAI_AGAIN` is a resolver that could not answer yet, which for a
 * tailnet name means the same thing to the user as a name that does not exist: look at DNS. */
const CODES: Readonly<Record<string, ConnectFailure>> = {
  ECONNREFUSED: "refused",
  ENOTFOUND: "notFound",
  EAI_AGAIN: "notFound",
};

/** The `code` on a thrown value: its own, or one behind the single cause `fetch` wraps it in.
 * A happy-eyeballs connect that tried several addresses reports an `AggregateError` whose own
 * `code` is the first address's, so the members are only consulted when it carries neither a code
 * nor a cause — and then the member whose code is one we name wins, because that is the failure
 * worth reporting. */
const verdictOf = (error: unknown, depth: number): ConnectFailure | undefined => {
  if (depth > 4 || typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string") return CODES[code];
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined) return verdictOf(cause, depth + 1);
  const members = (error as { errors?: unknown }).errors;
  if (Array.isArray(members)) {
    for (const member of members) {
      const named = verdictOf(member, depth + 1);
      if (named !== undefined) return named;
    }
  }
  return undefined;
};

export const connectFailure = (error: unknown): ConnectFailure => verdictOf(error, 0) ?? "other";
