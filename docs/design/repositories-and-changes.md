# Repository capabilities and change workflows

Status: implemented. The port lives in `@corvi/repositories`, the workflows in
`@corvi/workflows`, and the application composes them; this document remains the contract
specification the implementation follows.

The sketches below follow the shape of `opencode/packages/core/src/git.ts`: values and errors
first, then the service interface, then the Layer that implements it. They are specification,
not production code: the canonical schemas live in `packages/contracts`, the capability packages
are `packages/changes`, `packages/repositories` and `packages/workflows`, and the browser
operations live in `packages/client`. Where an implemented public API differs from a sketch
below, the exported API is authoritative.

A change owns its repository links, and the `repositories` capability performs checkout work on
concrete locations. The workflow reads the change and its links and calls checkouts with concrete
inputs, so neither capability imports the other. The first slice is the dashboard read
(`inspectChangeRepositories`) and the checkout policy (`provisionRepository`, `provisionChange`);
completion, cancellation, terminals and agents are later slices.

# Change
## Values
```ts
export const ChangeId = Schema.String.pipe(Schema.brand("corvi/ChangeId"))
export type ChangeId = typeof ChangeId.Type

export const ChangePhase = Schema.Literals([
  "Ideation",
  "Implementation",
  "Verification",
  "Blocked",
  "Completed",
  "Cancelled",
])
export type ChangePhase = typeof ChangePhase.Type

export class Change extends Schema.Class<Change>("Change")({
  changeId: ChangeId,
  title: Schema.String,
  workspaceLocation: Schema.String,
  /** The branch the change's checkouts use; defaults to the change id. */
  branch: Schema.String,
  phase: ChangePhase,
  createdAt: Schema.String,
  completedAt: Schema.optional(Schema.String),
}) {}

export type ChangeFilter = "Active" | "Archived"

export type CreateChangeInput = {
  readonly changeId: ChangeId
  readonly title: string
  readonly workspaceLocation: string
  /** Defaults to the change id. */
  readonly branch?: string
  readonly phase?: ChangePhase
}
```

## Errors
```ts
export class ChangeNotFound extends Schema.TaggedError<ChangeNotFound>()("ChangeNotFound", {
  changeId: ChangeId,
  message: Schema.String,
}) {}

export class ChangeIdTaken extends Schema.TaggedError<ChangeIdTaken>()("ChangeIdTaken", {
  changeId: ChangeId,
  message: Schema.String,
}) {}

export class InvalidTransition extends Schema.TaggedError<InvalidTransition>()("InvalidTransition", {
  changeId: ChangeId,
  from: ChangePhase,
  to: ChangePhase,
  message: Schema.String,
}) {}

export class ChangeConflict extends Schema.TaggedError<ChangeConflict>()("ChangeConflict", {
  changeId: ChangeId,
  expected: Schema.Number,
  actual: Schema.Number,
  message: Schema.String,
}) {}

export class ChangeStoreError extends Schema.TaggedError<ChangeStoreError>()("ChangeStoreError", {
  /** Absent for store-wide operations such as listing the changes root. */
  changeId: Schema.optional(ChangeId),
  operation: Schema.Literals(["read", "write"]),
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}
```

## Interface

Allowed transitions:

- `Ideation`, `Implementation`, `Verification` and `Blocked` are the manual phases and may move
  among themselves in any direction.
- `Completed` and `Cancelled` are terminal, set `completedAt`, and are entered by the
  complete/cancel workflows, not by hand.
- Leaving `Ideation` for another manual phase moves the linked ticket to its start status (and a
  backlog issue onto the active sprint). The move runs once, guarded by the `startedAt` fact on
  the record — not by idempotence of its own — so returning to `Ideation` and leaving again is
  safe because nothing runs the second time.

```ts
export interface Interface {
  readonly getChange: (changeId: ChangeId) => Effect.Effect<Change, ChangeNotFound | ChangeStoreError>
  readonly listChanges: (filter: ChangeFilter) => Effect.Effect<readonly Change[], ChangeStoreError>
  readonly createChange: (input: CreateChangeInput) => Effect.Effect<Change, ChangeIdTaken | ChangeStoreError>
  readonly transitionTo: (
    changeId: ChangeId,
    phase: ChangePhase,
  ) => Effect.Effect<Change, ChangeNotFound | InvalidTransition | ChangeConflict | ChangeStoreError>
}
```

`onPhaseTransition` is deliberately absent: a transition returns the updated change, and the
callable complete/cancel workflows — and the hand edit that moves a manual phase — decide what
follows. The change service does not invoke repository, terminal or provider behaviour.

## Service and implementation
```ts
export class ChangeService extends Context.Service<ChangeService, Interface>()("corvi/ChangeService") {}

export const layer = Layer.effect(
  ChangeService,
  Effect.gen(function* () {
    const store = yield* ChangeStore

    const getChange = Effect.fn("Change.getChange")(function* (changeId: ChangeId) {
      const change = yield* store.read(changeId)
      if (!change) return yield* new ChangeNotFound({ changeId })
      return change
    })

    const listChanges = Effect.fn("Change.listChanges")(function* (filter: ChangeFilter) {
      const changes = yield* store.list()
      return changes.filter((change) => (filter === "Archived" ? isFinished(change) : !isFinished(change)))
    })

    const createChange = Effect.fn("Change.createChange")(function* (input: CreateChangeInput) {
      const existing = yield* store.read(input.changeId)
      if (existing) return yield* new ChangeIdTaken({ changeId: input.changeId })
      return yield* store.create(
        new Change({
          changeId: input.changeId,
          title: input.title,
          workspaceLocation: input.workspaceLocation,
          branch: input.branch ?? input.changeId,
          phase: input.phase ?? "Ideation",
          createdAt: now(),
        }),
      )
    })

    const transitionTo = Effect.fn("Change.transitionTo")(function* (
      changeId: ChangeId,
      phase: ChangePhase,
    ) {
      const change = yield* getChange(changeId)
      if (!allowedTransition(change.phase, phase))
        return yield* new InvalidTransition({ changeId, from: change.phase, to: phase })
      // The store applies the patch as one atomic read-modify-write with a revision check;
      // a concurrent writer surfaces as ChangeConflict.
      return yield* store.patch(changeId, {
        phase,
        ...(isTerminal(phase) ? { completedAt: now() } : {}),
      })
    })

    return { getChange, listChanges, createChange, transitionTo }
  }),
)
```

`ChangeStore` is the file-backed store (records, documents, archive location, repository links);
its consistency and revision rules are its own contract. `allowedTransition`, `isTerminal` and
`isFinished` are pure rules next to the service.

# Change repositories

A repository link belongs to a change: which source it touches, the name it is filed under, and
the checkout method chosen for it. The `changes` capability owns this data and performs no Git
work. `stateOf` and `checkoutLocationOf` are pure projections over the change and its links.

## Values
```ts
export const RepositoryId = Schema.String.pipe(Schema.brand("corvi/RepositoryId"))
export type RepositoryId = typeof RepositoryId.Type

export const DirectoryName = Schema.String.pipe(Schema.brand("corvi/DirectoryName"))
export type DirectoryName = typeof DirectoryName.Type

export const CheckoutLocation = Schema.Literals(["new", "original"])
export type CheckoutLocation = typeof CheckoutLocation.Type

export const BranchPlan = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("change") }),
  Schema.Struct({ kind: Schema.Literal("current") }),
  Schema.Struct({ kind: Schema.Literal("existing"), name: Schema.String }),
])
export type BranchPlan = typeof BranchPlan.Type

export class Repository extends Schema.Class<Repository>("Repository")({
  changeId: ChangeId,
  repositoryId: RepositoryId,
  directoryName: DirectoryName,
  originalLocation: Schema.String,
  location: CheckoutLocation,
  branch: BranchPlan,
  base: Schema.optional(Schema.String),
  target: Schema.optional(Schema.String),
}) {}

export type RepositoryState = "Concept" | "Active" | "Archived"

/** The row's state is a projection of the change, not a stored field. */
export const stateOf = (change: Change): RepositoryState =>
  change.phase === "Ideation"
    ? "Concept"
    : change.phase === "Completed" || change.phase === "Cancelled"
      ? "Archived"
      : "Active"

/** New-location checkouts live under the workspace, named after the repository; the
 * original-location methods keep using the source checkout. */
export const checkoutLocationOf = (change: Change, repository: Repository): string =>
  repository.location === "new"
    ? join(change.workspaceLocation, repository.directoryName)
    : repository.originalLocation

/** Which branch a checkout's facts follow: the change's own, a named existing branch, or
 * whatever the checkout has checked out now — observed live at read time, never recorded. */
export type EffectiveBranch =
  | { readonly _tag: "Recorded"; readonly name: string }
  | { readonly _tag: "Observed" }

export const effectiveBranchOf = (changeBranch: string, branch: BranchPlan): EffectiveBranch

export type RepositoryRef = {
  readonly changeId: ChangeId
  readonly repositoryId: RepositoryId
}

export type AddRepositoryInput = {
  readonly changeId: ChangeId
  /** The link's directory name and id derive from this path's last component. */
  readonly originalLocation: string
  readonly location: CheckoutLocation
  readonly branch: BranchPlan
  readonly base?: string
  readonly target?: string
}
```

`stateOf` follows the outline: `Concept` while the change is an idea, `Archived` once the change
is finished, `Active` in between. There is no stored "checkout applied" fact: a link that failed
to provision still reads `Active`, and what says otherwise is the `Missing` checkout from
inspection plus the operation journal.

## Errors
```ts
export class RepositoryNotFound extends Schema.TaggedError<RepositoryNotFound>()(
  "RepositoryNotFound",
  {
    changeId: ChangeId,
    repositoryId: RepositoryId,
    message: Schema.String,
  },
) {}

export class DuplicateDirectoryName extends Schema.TaggedError<DuplicateDirectoryName>()(
  "DuplicateDirectoryName",
  {
    changeId: ChangeId,
    directoryName: DirectoryName,
    message: Schema.String,
  },
) {}

export class RepositoryStoreError extends Schema.TaggedError<RepositoryStoreError>()(
  "RepositoryStoreError",
  {
    changeId: ChangeId,
    operation: Schema.Literals(["read", "write"]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}
```

## Interface
```ts
export interface Interface {
  readonly listRepositories: (changeId: ChangeId) => Effect.Effect<readonly Repository[], RepositoryStoreError>
  readonly addRepository: (
    input: AddRepositoryInput,
  ) => Effect.Effect<Repository, DuplicateDirectoryName | RepositoryStoreError>
  /** Removes the link; deleting an owned checkout is a completion step, not a link edit. */
  readonly removeRepository: (input: RepositoryRef) => Effect.Effect<void, RepositoryNotFound | RepositoryStoreError>
}
```

## Service and implementation
```ts
export class ChangeRepositories extends Context.Service<ChangeRepositories, Interface>()("corvi/ChangeRepositories") {}

export const layer = Layer.effect(
  ChangeRepositories,
  Effect.gen(function* () {
    const store = yield* ChangeStore

    const listRepositories = Effect.fn("ChangeRepositories.listRepositories")(function* (changeId: ChangeId) {
      return yield* store.listRepositories(changeId)
    })

    const addRepository = Effect.fn("ChangeRepositories.addRepository")(function* (input: AddRepositoryInput) {
      const existing = yield* store.listRepositories(input.changeId)
      if (existing.some((repository) => repository.directoryName === input.directoryName))
        return yield* new DuplicateDirectoryName({
          changeId: input.changeId,
          directoryName: input.directoryName,
        })
      // ChangeStore assigns repositoryId and persists the link with the change.
      return yield* store.addRepository(input)
    })

    const removeRepository = Effect.fn("ChangeRepositories.removeRepository")(function* (input: RepositoryRef) {
      const removed = yield* store.removeRepository(input.changeId, input.repositoryId)
      if (!removed) return yield* new RepositoryNotFound(input)
    })

    return { listRepositories, addRepository, removeRepository }
  }),
)
```

The store keeps one record per change, `change.json`, in the versioned format the record schema
(`@corvi/contracts/api`'s `ChangeWireDto`) describes: the change's fields and one `checkouts`
entry per source repository — the same spec the wire carries — stamped with `formatVersion`. A
record without the stamp is read as the current shape; a record carrying more than this version
writes is read best-effort and never written — the downgrade fence refuses every write with
`ChangeFormatTooNew`. A terminal transition archives the change directory.

# Repositories (Git)

The `repositories` capability performs checkout work on concrete locations. It does not know about
changes or links: it receives a source, a destination, and a branch. All Git access goes through
the `Git` adapter below, which stays private to this package.

## Values
```ts
export type CheckoutInspection =
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Present"; readonly branch?: string; readonly head?: string }
```

## Errors
```ts
export class NotARepository extends Schema.TaggedError<NotARepository>()("NotARepository", {
  directory: Schema.String,
}) {}

export class CheckoutError extends Schema.TaggedError<CheckoutError>()("CheckoutError", {
  operation: Schema.Literals([
    "inspect",
    "switch",
    "add-worktree",
    "remove-worktree",
    "fetch",
    "merge",
    "pull",
  ]),
  directory: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}
```

## Interface
```ts
export interface Interface {
  /** Reads the recorded location; absence is a value, unreadable is an error. */
  readonly inspectCheckout: (directory: AbsolutePath) => Effect.Effect<CheckoutInspection, CheckoutError>
  /** Whether removing this checkout would destroy anything: uncommitted changes to tracked files
   * refuse outright; untracked files, and commits the base cannot prove it has, are acknowledged
   * first. */
  readonly assessRemoval: (input: {
    readonly worktree: AbsolutePath
    readonly branch?: string
  }) => Effect.Effect<RemovalAssessment, NotARepository | CheckoutError>
  /** After a checkout is gone: delete the branch when the base proves its content landed,
   * report it kept when it remains, or absent when it never existed. */
  readonly removeBranchIfIntegrated: (input: {
    readonly repository: AbsolutePath
    readonly branch: string
  }) => Effect.Effect<BranchCleanup, NotARepository | CheckoutError>
  /** Creates the linked worktree the change asked for: an existing branch is attached, a
   * missing one is created from `base` (the repository default when absent); the checkout
   * policy fetches first and refreshes after. */
  readonly provisionLinkedWorktree: (input: {
    readonly source: AbsolutePath
    readonly directory: AbsolutePath
    readonly branch: string
    readonly base?: string
  }) => Effect.Effect<void, NotARepository | CheckoutError>
  /** Switches the source checkout itself to the change's branch, creating it when needed; a
   * dirty checkout is left exactly as it is. */
  readonly provisionInPlace: (input: {
    readonly source: AbsolutePath
    readonly branch: string
    readonly base?: string
  }) => Effect.Effect<InPlaceOutcome, NotARepository | CheckoutError>
  /** Removes a linked worktree. No first-slice workflow calls this. */
  readonly removeWorktree: (input: {
    readonly worktree: AbsolutePath
    readonly force: boolean
  }) => Effect.Effect<void, NotARepository | CheckoutError>
}
```

The checkout policy is application policy and stays in `changes`; the link's location and branch
kind map to the capability's concrete inputs in the workflow: `location: original` goes to
`provisionInPlace`, `location: new` to `provisionLinkedWorktree`, `branch.kind: current` to
neither (the checkout is adopted untouched), `branch.kind: change` passes `createMissing: true`
and the link's `base`, and `branch.kind: existing` passes `createMissing: false` and the named
branch. The capability resolves an existing selection against actual local and remote refs:
provisioning attaches its local branch (explicitly creating a tracking branch when remote-only),
verification compares that local name, and refresh uses its resolved remote/upstream ref. Exact
local names win; ambiguous remote names and conflicting upstreams fail without mutation. The
recorded selection remains unchanged. Existing selections fetch their resolved remote; new
branches retain the origin fetch/default-base policy. The capability only knows concrete sources
and destinations; it supplies base selection (`origin/<default>`, else a local `main`/`master`),
while the workflow owns fetch-before-provision sequencing. `InPlaceOutcome` is
`already | switched | created | skipped-dirty`, so a dirty checkout is reported rather than
touched.

## Service and implementation
```ts
export class Repositories extends Context.Service<Repositories, Interface>()("corvi/Repositories") {}

export const layer = Layer.effect(
  Repositories,
  Effect.gen(function* () {
    const git = yield* Git.Service

    const discover = Effect.fnUntraced(function* (directory: AbsolutePath) {
      const repository = yield* git.repo.discover(directory)
      if (!repository) return yield* new NotARepository({ directory })
      return repository
    })

    const inspectCheckout = Effect.fn("Repositories.inspectCheckout")(function* (directory: AbsolutePath) {
      const repository = yield* git.repo.discover(directory).pipe(
        Effect.mapError(
          (cause) =>
            new CheckoutError({
              operation: "inspect",
              directory,
              message: "could not read the checkout",
              cause,
            }),
        ),
      )
      if (!repository) return { _tag: "Missing" } satisfies CheckoutInspection
      const observed = yield* Effect.all([git.history.branch(repository), git.history.head(repository)]).pipe(
        Effect.mapError(
          (cause) =>
            new CheckoutError({
              operation: "inspect",
              directory,
              message: "could not read the checkout",
              cause,
            }),
        ),
      )
      const [branch, head] = observed
      return { _tag: "Present", branch, head } satisfies CheckoutInspection
    })

    const removeWorktree = Effect.fn("Repositories.removeWorktree")(function* (input: {
      readonly worktree: AbsolutePath
      readonly force: boolean
    }) {
      const repository = yield* discover(input.worktree)
      yield* git.worktree.remove({ repository, directory: input.worktree, force: input.force }).pipe(
        Effect.mapError(
          (cause) =>
            new CheckoutError({
              operation: "remove-worktree",
              directory: input.worktree,
              message: "could not remove the worktree",
              cause,
            }),
        ),
      )
    })

    return { inspectCheckout, removeWorktree }
  }),
)
```

`inspectCheckout` returns `Missing` when `discover` finds no repository at the recorded location;
the first slice does not yet tell an absent directory from a replaced one. Git failures are errors,
not `Missing`.

# Git (adapter)

The `Git` adapter is private to `repositories`; composition supplies it. The first slice needs this
subset; the names and shapes follow `opencode/packages/core/src/git.ts`:

```ts
export class Repository extends Schema.Class<Repository>("Git.Repository")({
  worktree: AbsolutePath,
  gitDirectory: AbsolutePath,
  commonDirectory: AbsolutePath,
}) {}

export class OperationError extends Schema.TaggedError<OperationError>()("Git.OperationError", {
  operation: Schema.Literals([
    "discover",
    "checkout",
    "create",
    "remove",
    "status",
    "upstream",
    "integration",
    "merge",
    "pull",
  ]),
  message: Schema.String,
  directory: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Unknown),
}) {}

export interface Interface {
  readonly repo: {
    readonly discover: (directory: AbsolutePath) => Effect.Effect<Repository | undefined, OperationError>
  }
  readonly history: {
    readonly branch: (repository: Repository) => Effect.Effect<string | undefined, OperationError>
    readonly head: (repository: Repository) => Effect.Effect<string | undefined, OperationError>
  }
  readonly sync: {
    /** `git merge --ff-only <to>`: moves HEAD exactly when that is a fast-forward; a refusal
     * carries git's own verdict as the message. */
    readonly mergeFastForwardOnly: (
      repository: Repository,
      input: { to: string },
    ) => Effect.Effect<void, OperationError>
  }
  readonly worktree: {
    readonly remove: (input: { repository: Repository; directory: AbsolutePath; force: boolean }) => Effect.Effect<void, OperationError>
  }
}

export class Service extends Context.Service<Service, Interface>()("corvi/GitService") {}
```

The identity `{ worktree, gitDirectory, commonDirectory }` is what makes linked worktrees
comparable; `commonDirectory` is the repository identity. `discover` keeps an error channel so a
failed read is not mistaken for absence (the opencode version currently swallows it). The opencode
implementation targets Effect 4 (`effect/unstable/process`, `Schema.TaggedError`), and the
operations are adapted to Corvi's own interfaces rather than imported wholesale.

# Workflows

The first slice has callable operations: one read for the dashboard and the checkout policy that
creation, a repository edit and a row's action share. They live in `workflows`, take their
dependencies from context, and are ordinary Effect programs — no engine, no event handlers, no
HTTP. A route, a test, and a status action call the same operation.

## Values
```ts
export type RepositoryView = {
  readonly repository: Repository
  readonly state: RepositoryState
  readonly checkoutLocation: string
  readonly checkout: CheckoutInspection
}

/** One repository's whole checkout run: fetch, provision, fast-forward. The refresh is always
 * there to read; `error` is why the checkout work stopped, then. */
export type CheckoutOutcome = {
  readonly repository: Repository
  readonly checkoutLocation: string
  readonly error?: NotARepository | CheckoutError
  readonly refresh: RefreshReport
}

/** One journal entry of an operation that can stop half way. `waiting` is written with the plan,
 * before anything runs, so a page can show what is still coming. */
export type OperationStep = {
  readonly id: string
  readonly label: string
  readonly state: "waiting" | "running" | "done" | "failed"
  readonly detail?: string
}
```

## Progress port
```ts
export interface ProgressInterface {
  readonly record: (input: {
    readonly changeId: ChangeId
    readonly step: OperationStep
  }) => Effect.Effect<void, ChangeStoreError>
}

export class OperationProgress extends Context.Service<OperationProgress, ProgressInterface>()("corvi/OperationProgress") {}
```

The port is exposed by `@corvi/changes/progress`; the node adapter appends steps to
`<root>/<changeId>/operations.json`. A half provisioned change has to stay legible from a page
that was never opened, and completion uses the same record. A failed repository is an outcome,
not an error — it stays visible instead of being lost.

## Interface
```ts
export interface Interface {
  readonly inspectChangeRepositories: (
    changeId: ChangeId,
  ) => Effect.Effect<
    readonly RepositoryView[],
    ChangeNotFound | ChangeStoreError | RepositoryStoreError | CheckoutError
  >
  readonly provisionRepository: (
    changeId: ChangeId,
    repositoryId: RepositoryId,
  ) => Effect.Effect<
    CheckoutOutcome,
    ChangeNotFound | RepositoryNotFound | ChangeStoreError | RepositoryStoreError
  >
  readonly provisionChange: (
    changeId: ChangeId,
  ) => Effect.Effect<readonly CheckoutOutcome[], ChangeNotFound | ChangeStoreError | RepositoryStoreError>
  /** The freshness move alone, on the checkout that is there: the Fast-forward action. */
  readonly refreshRepository: (
    changeId: ChangeId,
    repositoryId: RepositoryId,
  ) => Effect.Effect<RefreshReport, ChangeNotFound | RepositoryNotFound | ChangeStoreError | RepositoryStoreError>
}
```

## Service and implementation
```ts
export class ChangeWork extends Context.Service<ChangeWork, Interface>()("corvi/ChangeWork") {}

export const layer = Layer.effect(
  ChangeWork,
  Effect.gen(function* () {
    const changes = yield* ChangeService
    const links = yield* ChangeRepositories
    const repositories = yield* Repositories
    const progress = yield* OperationProgress

    const inspectChangeRepositories = Effect.fn("ChangeWork.inspectChangeRepositories")(function* (
      changeId: ChangeId,
    ) {
      const change = yield* changes.getChange(changeId)
      const repositoriesForChange = yield* links.listRepositories(changeId)
      return yield* Effect.forEach(
        repositoriesForChange,
        (repository) => {
          const checkoutLocation = checkoutLocationOf(change, repository)
          return repositories.inspectCheckout(AbsolutePath.make(checkoutLocation)).pipe(
            Effect.map(
              (checkout): RepositoryView => ({
                repository,
                state: stateOf(change),
                checkoutLocation,
                checkout,
              }),
            ),
          )
        },
        { concurrency: 4 },
      )
    })

    // The checkout policy belongs to the application: the link's location and branch kind map
    // to the capability's concrete inputs here, and nowhere else. Freshness is one sequence per
    // repository — fetch when there is a remote, provision, fast-forward-only — and every
    // checkout problem is captured as the outcome's data, so one repository's trouble is a
    // report, never a stopped run.
    //
    //   current  -> no fetch, no switch, no refresh (a stored (new, current) is this
    //               repository's failure, not the run's)
    //   fetch    -> `FetchFailed` and stop there when it will not answer: nothing is created
    //               or moved on refs that may be stale
    //   provision-> `provisionInPlace` / `provisionLinkedWorktree` (attach for `existing`);
    //               `skipped-dirty` becomes `LeftAlone`
    //   refresh  -> `fastForwardBranch` to `base ?? the repository default` for a change
    //               branch, the resolved remote/upstream ref for an existing one
    const provisionLink = (change: Change, repository: Repository): Effect<CheckoutOutcome>

    // One journal entry per repository (running -> done/failed with what the refresh did), each
    // entry and its checkout work inside a per-change lock: creation, a repository edit, the
    // row's retry and the row's fast-forward all arrive here and must not race one destination.
    const provisionChange = (changeId: ChangeId): Effect<readonly CheckoutOutcome[]>
```

The same policy serves creation, a repository edit, a row's retry and the Local changes card's
**Fast-forward** action. A failed repository is the outcome's data — a report per repository, not
a stopped run. `describeProvisionError` maps the typed union to the short line the journal shows;
`describeCheckout` folds in the refresh's outcome (`advanced to …`, `left-alone: …`,
`fetch failed: …`).

# Change lifecycle

Completion and cancellation are callable workflows over the same capabilities. They are the only
writers of terminal phases. `assess*` is the page's read; the mutating operations recheck their
facts before acting, because an earlier assessment is not authorization to delete against stale
state. The implementation is `@corvi/workflows/lifecycle`.

## Values
```ts
export type AcknowledgementCode =
  | "review-pending"
  | "unpushed"
  | "untracked"
  | "ownership-unverified"
  | "shared-worktree"
  | "provider-veto"

export type LifecycleReason = {
  readonly code: AcknowledgementCode | "dirty-worktree" | "finished"
  readonly subject?: RepositoryRef
  readonly kind: "forceable" | "hard"
  readonly text: string
  /** Fingerprints the observed facts: changed facts need a fresh acknowledgement. */
  readonly facts: string
}

export type Readiness =
  | { readonly _tag: "Ready"; readonly toMerge: readonly OutstandingPullRequest[] }
  | {
      readonly _tag: "AcknowledgementRequired"
      readonly reasons: readonly LifecycleReason[]
      readonly toMerge: readonly OutstandingPullRequest[]
    }
  | {
      readonly _tag: "Blocked"
      readonly reasons: readonly LifecycleReason[]
      readonly toMerge: readonly OutstandingPullRequest[]
    }

export type Acknowledgement = {
  readonly code: AcknowledgementCode
  readonly subject?: RepositoryRef
  readonly facts: string
}

export type LifecycleOutcome =
  | {
      readonly _tag: "Done"
      readonly change: Change
      readonly notes: readonly string[]
      readonly loose: readonly string[]
    }
  | {
      readonly _tag: "NeedsAcknowledgement"
      readonly operation: "complete" | "cancel"
      readonly reasons: readonly LifecycleReason[]
      readonly toMerge: readonly OutstandingPullRequest[]
    }
  | {
      readonly _tag: "Blocked"
      readonly operation: "complete" | "cancel"
      readonly reasons: readonly LifecycleReason[]
      readonly toMerge: readonly OutstandingPullRequest[]
    }
```

## Provider ports
```ts
export type PullRequestState = {
  readonly repository: RepositoryRef
  readonly number: number
  readonly ready: boolean
  readonly merged: boolean
  readonly reason?: string
}

export interface PullRequestsInterface {
  readonly readiness: (input: {
    readonly change: Change
    readonly repository: RepositoryRef
    /** The click path forgets cached reads and fetches before deciding; the poll does not. */
    readonly fresh: boolean
  }) => Effect.Effect<PullRequestState, ProviderError>
  readonly merge: (input: {
    readonly change: Change
    readonly repository: RepositoryRef
    readonly number: number
  }) => Effect.Effect<string | undefined, ProviderError>
  /** Open pull requests, for a cancellation's loose ends. */
  readonly outstanding: (change: Change) => Effect.Effect<readonly OutstandingPullRequest[], ProviderError>
}

export type OutstandingPullRequest = {
  readonly repository: RepositoryRef
  readonly number: number
}

export interface IssuesInterface {
  readonly transition: (change: Change) => Effect.Effect<string | undefined, ProviderError>
  /** Where the issue stands, for a cancellation's loose ends: one line each. */
  readonly current: (change: Change) => Effect.Effect<readonly string[], ProviderError>
}

export interface TerminalSessionsInterface {
  /** Stops the session this change owns; never one chosen by name, port, or resemblance. */
  readonly stop: (changeId: ChangeId) => Effect.Effect<void, TerminalError>
}
```

The ports are declared by the workflow and supplied by server composition; `changes` and
`repositories` never import a provider. `outstanding` and `current` feed a cancellation's
loose-end list, and a failed lookup is a note there, never a blocker. The removal facts the
operations consume come from
`repositories`: dirty, untracked, and unpushed state, ownership (created, borrowed, unverified), and whether
another active change references the same checkout. That needs Git status, upstream comparison,
and integration proof; those additions arrive with the mutation slice, not the read slice.

## Interface
```ts
export interface Interface {
  readonly assessCompletion: (
    changeId: ChangeId,
    options?: { readonly fresh?: boolean },
  ) => Effect.Effect<
    Readiness,
    ChangeNotFound | ChangeStoreError | RepositoryStoreError | ProviderError | CheckoutError
  >
  readonly completeChange: (input: {
    readonly changeId: ChangeId
    readonly acknowledgements?: readonly Acknowledgement[]
    /** The fresh assessment the click path already made; absent, the workflow takes its own. */
    readonly assessment?: Readiness
  }) => Effect.Effect<
    LifecycleOutcome,
    | ChangeNotFound
    | InvalidTransition
    | ChangeConflict
    | ChangeOperationInProgress
    | ChangeStoreError
    | RepositoryStoreError
    | ProviderError
    | TerminalError
    | CheckoutError
  >
  readonly assessCancellation: (
    changeId: ChangeId,
  ) => Effect.Effect<Readiness, ChangeNotFound | ChangeStoreError | RepositoryStoreError | CheckoutError>
  readonly cancelChange: (input: {
    readonly changeId: ChangeId
    readonly acknowledgements?: readonly Acknowledgement[]
  }) => Effect.Effect<
    LifecycleOutcome,
    | ChangeNotFound
    | InvalidTransition
    | ChangeConflict
    | ChangeOperationInProgress
    | ChangeStoreError
    | RepositoryStoreError
    | ProviderError
    | TerminalError
    | CheckoutError
  >
}

export class ChangeLifecycle extends Context.Service<ChangeLifecycle, Interface>()("corvi/workflows/ChangeLifecycle") {}
```

## Ordering and failure contract

**Complete** — an idea is `Blocked`, never acknowledgeable:

1. Read the change and its links; assess provider readiness and removal safety per repository,
   in parallel, fresh at the click. The app hands that fresh assessment to `completeChange`, so
   one click makes one readiness check.
2. Every forceable reason must be acknowledged with matching facts; changed facts invalidate the
   acknowledgement. Hard reasons — an idea, uncommitted changes to tracked files — block
   regardless.
3. Journal the plan first — each merge, the issue step, the worktrees, the terminal, the archive,
   recorded as `waiting` — then run it, updating each step as it starts and finishes.
4. Merge eligible pull requests sequentially; a failure stops later steps and journals where.
5. Run the issue transition.
6. Remove only safe, Corvi-owned checkouts; a shared worktree or unresolved ownership blocks.
7. Stop the terminal session this change owns.
8. Transition to `Completed` and archive; observer failures are notes, not failures.

**Cancel** — an idea is allowed; external systems are left alone:

1. Read the change and its links; assess removal safety per checkout.
2. Uncommitted changes to tracked files block; untracked files and unpushed commits need
   acknowledgement, each naming what it found.
3. Collect loose ends from providers before removal; a failed lookup is a note, not a blocker.
   The plan (loose ends, worktrees, terminal, archive) is journaled as `waiting` before anything
   runs.
4. Remove only safe, Corvi-owned checkouts; keep the branch when its content is not in the base.
5. Stop the owned terminal session.
6. Transition to `Cancelled` and archive; list what was deliberately left alone.

## Guarantees

- One lifecycle operation per change at a time; a second is `ChangeOperationInProgress`.
- Acknowledgements name a reason, a subject, and the observed facts; there is no `force: true`
  in the contract.
- Destructive steps recheck before acting; a stale or changed fact requires a fresh decision.
- Destructive steps are never retried automatically; a retry reconciles with the journal and
  skips what is already done.
- Borrowed checkouts are never removed; unresolved ownership blocks rather than guesses.

# API (transport boundary)

The dashboard reads one change's repositories. The route decodes the path, calls the workflow, and
encodes the view; the client exposes a named method that returns the same decoded shape. Both
import the schema from `@corvi/contracts/api` (shown below); there is no caller-selected response
generic. This read is wired first: the app serves it (`src/change/repositories-route.ts`) from the
change store, which materializes its repository links — the association surface, not the
record-format migration — on write; `apps/server/test/repositoriesEndpoint.test.ts` drives the route and the
client against each other, and the change page's `CheckoutsCard` consumes the typed client in
the browser (`tests/integration/e2e/pages.test.ts`).

## Contract
```ts
export const RepositoryViewSchema = Schema.Struct({
  repositoryId: RepositoryId,
  directoryName: DirectoryName,
  state: Schema.Literals(["Concept", "Active", "Archived"]),
  checkoutLocation: Schema.String,
  checkout: Schema.Union([
    Schema.TaggedStruct("Missing", {}),
    Schema.TaggedStruct("Present", {
      branch: Schema.optional(Schema.String),
      head: Schema.optional(Schema.String),
    }),
  ]),
})
export type RepositoryViewDto = typeof RepositoryViewSchema.Type

export const endpoint = "GET /api/changes/:changeId/repositories" as const
```

## Server route
```ts
// apps/server — transport adapter: decode, invoke, encode
export const inspectChangeRepositoriesRoute = (request: {
  readonly params: { readonly changeId: string }
}): Effect.Effect<readonly RepositoryViewDto[], HttpError, ChangeWork> =>
  Effect.gen(function* () {
    const changeId = yield* decode(ChangeId, request.params.changeId) // untrusted path input
    const work = yield* ChangeWork
    const views = yield* work.inspectChangeRepositories(changeId)
    return views.map(toDto)
  }).pipe(
    Effect.catchTags({
      ChangeNotFound: () => new HttpError({ status: 404, message: "change not found" }),
      ChangeStoreError: (error) => new HttpError({ status: 500, message: error.message }),
      RepositoryStoreError: (error) => new HttpError({ status: 500, message: error.message }),
      CheckoutError: (error) => new HttpError({ status: 500, message: error.message }),
    }),
  )
```

## Client
```ts
// client — Promise-facing for React
export interface ChangesClient {
  readonly inspectRepositories: (changeId: ChangeId) => Promise<readonly RepositoryViewDto[]>
}

export const makeChangesClient = (baseUrl: string): ChangesClient => ({
  inspectRepositories: async (changeId) => {
    const response = await fetch(`${baseUrl}/api/changes/${encodeURIComponent(changeId)}/repositories`)
    if (!response.ok) throw await decodeFailure(response)
    return Schema.decodeUnknownSync(Schema.Array(RepositoryViewSchema))(await response.json())
  },
})
```

Domain failures map to transport status here and nowhere else; the workflow and capability errors
stay typed. The client throws a classified failure rather than a bare `Error`.

## The checkout run's response

Creation, a repository edit and a row's action share one shape: one schema, one route per
operation, one named client method each.

```ts
export const ProvisionedChangeSchema = Schema.Struct({
  change: ChangeWireSchema,
  provision: Schema.mutable(Schema.Array(ProvisionResultSchema)),
  refresh: Schema.mutable(Schema.Array(RefreshOutcomeSchema)),
  // The change's directory; the create route sets it, the others may leave it absent.
  changeDir: Schema.optional(Schema.String),
})
export type ProvisionedChangeDto = typeof ProvisionedChangeSchema.Type
```

```ts
// client — Promise-facing for React
export interface ChangesClient {
  readonly inspectRepositories: (changeId: ChangeId) => Promise<readonly RepositoryViewDto[]>
  readonly create: (body: CreateChangeBodyDto) => Promise<ProvisionedChangeDto>
  readonly setRepositories: (changeId: ChangeId, body: ReposBodyDto) => Promise<ProvisionedChangeDto>
}
```

A failed checkout is a 200: it is a business outcome, not a transport failure. The response
carries `provision` and `refresh` — what each integration and each checkout reported; the client
refetches the read endpoint for rows. The journal is durable, so a reload can read what happened;
streaming those steps live needs replay and cancellation semantics and is not part of this slice.
A partial run stays visible as those reports, `Missing` rows, and the journal; a failed row's own
action is the retry.

`PATCH /api/changes/:changeId` is how a phase changes by hand. It is one conditional write: the
record is written only onto the revision the server's own read saw for that request, inside the
process-wide record lock that the capability store's own writer also holds. The body carries no
client revision (`state`/`title` only), so this is not browser-side CAS: it guards a write that
lands between the server's read and its write — two overlapping PATCHes, a background title
refresh, or a completion landing in between — and a PATCH cannot overwrite a concurrent
completion. The loser gets a 409 and runs
no side effects.

Its first departure from `Ideation` records `startedAt` with that write, and then moves the linked
ticket — after the write won, outside any checkout lock, and non-fatally: a failed move is logged
and the phase change stands. `startedAt` is the durable fact that makes the ticket move one-shot,
so returning to `Ideation` and leaving again neither reassigns the ticket nor pulls an advanced
one back. A terminal phase is refused there: it is what completing or cancelling sets.

The phase and the title are written together, not through `ChangeService.transitionTo`: two stores
writing the same file under two locks could half-apply a PATCH (phase landed, title refused). The
revision check is the app store's, and both writers share one lock, which is what makes the check
and the write atomic.

# Behavior tests

## Layers

| Layer | Supply | Assert |
| --- | --- | --- |
| Pure rules | nothing | allowed transitions, `stateOf`, `checkoutLocationOf`, `isFinished`, duplicate directory names |
| Workflow | scripted `ChangeService`, `ChangeRepositories`, `Repositories`, `OperationProgress` | one journal entry per repository, a scripted failure reported per repository, checkout-method mapping, fetch -> provision -> fast-forward ordering, per-change serialization |
| Links capability | real change store in isolated paths | add/list/remove links, duplicate rejection, links survive reload, remove touches no Git |
| Checkout capability | scripted `Git` | `Missing` vs `CheckoutError`, `NotARepository` for a non-repository source, inspect performs no mutation |
| Git adapter | real fixture repositories | identity via `commonDirectory` across linked worktrees, worktree add/remove, merge fast-forward (the verdict line, not git's `hint:` advice), unborn/detached HEAD, paths with spaces |
| Transport/client | route and client against the same schema | path decoding, one status per error tag, client decodes the server payload, malformed input rejected |

Scripted fakes fail on an unscripted operation; they never fall back to live I/O. Workflow tests
run Effects directly and use Deferred/events instead of sleeps.

## Existing coverage to preserve

| Current tests | Behavior to keep after retargeting |
| --- | --- |
| `changes`, `ideation`, `repos`, `provision`, `tooling` | idea vs started change, branch/base selection, in-place protection, archive readability |
| `complete`, `cancel`, `extensionStore`, `lifecycleFailures` | fresh checks, ordered steps, acknowledgement, dirty-work refusal, partial-failure reporting, extension-owned files |
| `review`, `cards`, `github`, `githubChecks`, `jira*`, `azure*` | status/diff/commit facts, provider reads and existing rendering |
| `settings`, `env`, `notes`, `wizardDraft` | workspace/credential separation, secret masking, unknown-field preservation, document/draft data |
| `terminal`, `events`, `origin`, `clean`, `node-runtime`, `serve`, `pages` | session survival, attachment cleanup, origin protection, owned processes, browser/native behavior |

`extensions`, `extension`, `extensionParity`, `outOfTreeExtensions` mostly test loader mechanics
that go away with the platform; the behavior they incidentally cover (included integrations,
per-workspace enablement, notes, Pi reporting) moves to the owning package tests before deletion.

## New acceptance cases

- Every manual phase — `Ideation` included — moves to every other by hand; a terminal phase is
  refused, and a concurrent writer surfaces as `ChangeConflict`.
- Leaving `Ideation` for `Implementation`, `Verification` or `Blocked` moves the linked ticket;
  moving between other phases does not.
- A scripted failure in the middle of provisioning is reported per repository with the other
  repositories provisioned, and writes a failed journal entry.
- `inspectChangeRepositories` returns `Missing` for a concept link without running a mutating Git
  command; an unreadable Git call is an error, not `Missing`.
- The checkout-method mapping is exact: `change`/`existing` on `original` call `provisionInPlace`
  (attach for `existing`), `change`/`existing` on `new` call `provisionLinkedWorktree`, and
  `current` calls neither and fetches nothing.
- A fetch that will not answer stops that repository before anything is created or moved, and
  reports `fetch failed: …`; the record and the other repositories go on.
- The refresh only ever fast-forwards: `advanced`/`current` when it can, `left-alone` with git's
  own reason when it cannot. Two checkout runs racing on one change leave exactly one worktree
  and one branch.
- The Local changes card offers **Fast-forward** only for a clean checkout with no commits of
  its own that is behind the ref the checkout policy advances to — the same target for change and
  existing branches — and the action refuses with a sentence when the policy could not advance
  it. It advances the existing checkout and never provisions one, and it refuses a repository
  that is not the change's own.
- Leaving `Ideation` moves the linked ticket once: a second departure after returning to
  `Ideation` neither reassigns nor re-transitions it.
- A PATCH decided on a revision that has moved on is a 409 and writes nothing; two PATCHes from
  one read leave exactly one winner, and the ticket move runs only for it.
- The "merged" verdict is measured against the branch's target (the spec's `target`, else its
  `base`, else the repository default read without guessing), not the display default branch; a
  branch whose target is its own remote counterpart reports unknown rather than merged.
- Two workspace layers with different roots do not share links or checkout paths.
- The transport test encodes a `RepositoryView` and both route and client decode it; every error
  tag maps to exactly one status.
- Real Git: linked worktrees share `commonDirectory`; `removeRepository` cannot reach Git, and the
  adapter's own removal refuses a dirty worktree unless forced.

Tests keep the wrapper rules from the [testing guide](../guides/testing.md): isolated
change/config/cache paths and cleanup owned by the run token.
