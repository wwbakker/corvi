/** The Actions page's file operations over the shared Markdown-file store: the scopes, the write
 * and delete, and the repository half. The shipped actions are listed under their own scope, for
 * the page's "show built-ins" and the create flow's templates; runs never read them. */
import { Result, Effect } from "effect";

import { parseActionFile } from "@corvi/actions/model";
import { builtinActionsDir } from "@corvi/actions/node";
import type {
  ActionFileRefDto,
  ActionFileWriteDto,
  ActionFilesResponseDto,
  ActionRepositoryFileRefDto,
  ActionRepositoryFileWriteDto,
  ActionRepositoryFilesResponseDto,
} from "@corvi/contracts/actions";
import type { BadRequestError } from "@corvi/contracts/errors";
import type { Change } from "@corvi/changes/record";
import { makeMarkdownFiles } from "../../capabilities/markdownFiles.ts";
import { actionRootsFor } from "./run.ts";

const files = makeMarkdownFiles({
  dirName: "actions",
  builtinDir: builtinActionsDir,
  parse: (text) => {
    const parsed = parseActionFile(text);
    return Result.isSuccess(parsed)
      ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
      : { problems: parsed.failure.reasons };
  },
  unreadable: "skip",
  empty: "skip",
  repositoryRoots: (change) => Effect.map(actionRootsFor(change), (roots) => roots.repositories),
});

/** What the page lists: the shipped files, the global ones, and each workspace's own. */
export const actionFiles = (): Effect.Effect<ActionFilesResponseDto> =>
  files.list() as Effect.Effect<ActionFilesResponseDto>;

/** Write one action file, refusing anything that is not an action. The id is the filename, so it
 * has to look like one. */
export const writeActionFile = (
  body: ActionFileWriteDto,
): Effect.Effect<ActionFilesResponseDto, BadRequestError> =>
  files.write(body.scope, body.workspace, body.id, body.text) as Effect.Effect<
    ActionFilesResponseDto,
    BadRequestError
  >;

/** Delete one action file. A deleted copy of a shipped action stays deleted. */
export const deleteActionFile = (
  ref: ActionFileRefDto,
): Effect.Effect<ActionFilesResponseDto, BadRequestError> =>
  files.remove(ref.scope, ref.workspace, ref.id) as Effect.Effect<ActionFilesResponseDto, BadRequestError>;

/** The change's repository actions, one block per checkout. */
export const repositoryActionFiles = (change: Change): Effect.Effect<ActionRepositoryFilesResponseDto> =>
  files.listRepositories(change) as Effect.Effect<ActionRepositoryFilesResponseDto>;

/** Write one repository action file. */
export const writeRepositoryActionFile = (
  change: Change,
  body: ActionRepositoryFileWriteDto,
): Effect.Effect<ActionRepositoryFilesResponseDto, BadRequestError> =>
  files.writeRepository(change, body.repository, body.id, body.text) as Effect.Effect<
    ActionRepositoryFilesResponseDto,
    BadRequestError
  >;

/** Delete one repository action file from its checkout. */
export const deleteRepositoryActionFile = (
  change: Change,
  ref: ActionRepositoryFileRefDto,
): Effect.Effect<ActionRepositoryFilesResponseDto, BadRequestError> =>
  files.removeRepository(change, ref.repository, ref.id) as Effect.Effect<
    ActionRepositoryFilesResponseDto,
    BadRequestError
  >;
