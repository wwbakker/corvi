import { Schema } from "effect";

/**
 * The change domain's own refusals: what creating a change and editing one by hand can say no
 * to, as typed values rather than HTTP statuses. The sentences are the ones the page shows; the
 * transport boundary (`apps/server/src/change/routes.ts`) decides whether a refusal is a 400 or a 409.
 */

/** A creation draft the core refuses: an invalid id, a state that is not a creation state, no
 * repository where one is needed, or two repositories sharing one name. */
export class InvalidChangeDraft extends Schema.TaggedError<InvalidChangeDraft>()("InvalidChangeDraft", {
  message: Schema.String,
}) {}

/** A change with this id already exists. */
export class ChangeAlreadyExists extends Schema.TaggedError<ChangeAlreadyExists>()("ChangeAlreadyExists", {
  changeId: Schema.String,
  message: Schema.String,
}) {}

/** A hand edit the core refuses. `conflict` marks the refusals that conflict with where the
 * change stands — a terminal state reached by hand, or a transition out of one — rather than an
 * unknown value. */
export class InvalidChangeEdit extends Schema.TaggedError<InvalidChangeEdit>()("InvalidChangeEdit", {
  message: Schema.String,
  conflict: Schema.Boolean,
}) {}

/** A checkout whose removal failed after its global agent extension links were already seen to:
 * `notes` says what was done to them (a repoint, or a link left to dangle), which stays true
 * whatever became of the checkout. `remains` is the folder it left when that is certainly no checkout
 * any more, and so cannot hold a commit; absent when it is one, or may be. */
export class CheckoutRemovalFailed extends Schema.TaggedError<CheckoutRemovalFailed>()(
  "CheckoutRemovalFailed",
  {
    message: Schema.String,
    notes: Schema.Array(Schema.String),
    remains: Schema.optionalKey(Schema.String),
  },
) {}
