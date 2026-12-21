# @corvi/changes

## Owns

Change records and lifecycle (reopening a cancelled change included), the repository links a
change owns, the shelves kept in its directory, the pure rules over them, and the file-backed
stores for them.

## Does not own

Git commands or checkouts, terminal or provider behaviour, HTTP, or dashboard presentation.

## Public entrypoints

- `./changes`, `./repositories`, `./shelves`, `./progress`: the services and ports for records,
  repository links, shelves and the operation journal
- `./rules`: the pure rules; `./record`: the record's format; `./errors`: the tagged errors
- `./store`: the `ChangeStore` port; `./node`: the file-backed store and the services over it

## Invariants

- Links and records share one envelope per change, so a record cannot be written without its
  links; writes replace the file atomically and serialize in-process.
- A missing change reads as no links for read-only queries; adding a link to an unknown change
  fails.
- Checkout-method policy stays here; the Git operations themselves do not.
- Cancelling records `cancelledFrom`; reopening (`ChangeService.reopen`) only takes a cancelled
  change back, moves its directory from the archive into its changes root without overwriting
  anything there, and clears `completedAt` and `cancelledFrom`.
- A shelf exists once its `shelf.json` is recorded; a prepared directory with only a patch is not
  listed. Shelf ids are confined to the change's `shelves/`.
