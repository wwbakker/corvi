/** The Subagents page's file operations over the shared Markdown-file store: the scopes, the write
 * and delete, and the repository half.
 *
 * The shipped profiles are listed under their own scope, for the page's "show built-ins" and the
 * create flow's templates; subagents never run from them.
 *
 * A profile that cannot be read is listed with that reason rather than hidden; a file that does
 * not parse is listed with its parser's reasons. The page is where both get fixed. */
import { Result, Effect } from "effect";

import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { parseSubagentProfileFile } from "@corvi/agents/subagent-profile";
import type {
  SubagentFileRefDto,
  SubagentFileWriteDto,
  SubagentFilesResponseDto,
  SubagentRepositoryFileRefDto,
  SubagentRepositoryFileWriteDto,
  SubagentRepositoryFilesResponseDto,
} from "@corvi/contracts/subagents";
import type { BadRequestError } from "@corvi/contracts/errors";
import type { Change } from "@corvi/changes/record";
import { makeMarkdownFiles } from "../../capabilities/markdownFiles.ts";
import { profileRootsFor } from "./run.ts";

const files = makeMarkdownFiles({
  dirName: "subagents",
  builtinDir: builtinSubagentProfilesDir,
  parse: (text) => {
    const parsed = parseSubagentProfileFile(text);
    return Result.isSuccess(parsed)
      ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
      : { problems: parsed.failure.reasons };
  },
  unreadable: "problem",
  empty: "list",
  repositoryRoots: (change) => Effect.map(profileRootsFor(change), (roots) => roots.repositories),
});

/** What the page lists: the shipped profiles, the global ones, and each workspace's own. */
export const subagentFiles = (): Effect.Effect<SubagentFilesResponseDto> =>
  files.list() as Effect.Effect<SubagentFilesResponseDto>;

/** Write one profile file, refusing anything that is not a profile. */
export const writeSubagentFile = (
  body: SubagentFileWriteDto,
): Effect.Effect<SubagentFilesResponseDto, BadRequestError> =>
  files.write(body.scope, body.workspace, body.id, body.text) as Effect.Effect<
    SubagentFilesResponseDto,
    BadRequestError
  >;

/** Delete one profile file. A deleted copy of a shipped profile stays deleted. */
export const deleteSubagentFile = (
  ref: SubagentFileRefDto,
): Effect.Effect<SubagentFilesResponseDto, BadRequestError> =>
  files.remove(ref.scope, ref.workspace, ref.id) as Effect.Effect<SubagentFilesResponseDto, BadRequestError>;

/** The change's repository profiles, one block per checkout. */
export const repositorySubagentFiles = (change: Change): Effect.Effect<SubagentRepositoryFilesResponseDto> =>
  files.listRepositories(change) as Effect.Effect<SubagentRepositoryFilesResponseDto>;

/** Write one repository profile file. */
export const writeRepositorySubagentFile = (
  change: Change,
  body: SubagentRepositoryFileWriteDto,
): Effect.Effect<SubagentRepositoryFilesResponseDto, BadRequestError> =>
  files.writeRepository(change, body.repository, body.id, body.text) as Effect.Effect<
    SubagentRepositoryFilesResponseDto,
    BadRequestError
  >;

/** Delete one repository profile file from its checkout. */
export const deleteRepositorySubagentFile = (
  change: Change,
  ref: SubagentRepositoryFileRefDto,
): Effect.Effect<SubagentRepositoryFilesResponseDto, BadRequestError> =>
  files.removeRepository(change, ref.repository, ref.id) as Effect.Effect<
    SubagentRepositoryFilesResponseDto,
    BadRequestError
  >;
