/**
 * Shared CLI I/O, formatting, flag helpers, force-refusal translation, and profile-file
 * operations shared across `action`, `subagent`, and `harness`.
 */
import { readFile } from "node:fs/promises";
import { ClientError, type CorviClient } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import { stringFlag, type ParsedArgs } from "../args.ts";
import { CliFailure, EXIT } from "../errors.ts";
import { GROUP_HELP } from "../help.ts";

export type Io = {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
};

export type Output<T> = { readonly value: T; readonly human: (value: T) => string };

export const emit = <T>(io: Io, json: boolean, output: Output<T>): void => {
  io.out(json ? JSON.stringify(output.value) : output.human(output.value));
};

export const requireChange = (changeId: string | undefined): ChangeId => {
  if (changeId === undefined) {
    throw new CliFailure(
      "no change given — pass --change <id>, or run inside a change directory",
      EXIT.usage,
    );
  }
  return ChangeId.make(changeId);
};

export const fileKey = (file: {
  readonly scope: string;
  readonly workspace?: string;
  readonly repository?: string;
  readonly id: string;
}): string => {
  const origin = file.repository ?? file.workspace;
  return `${file.scope}:${origin === undefined ? "" : `${origin}:`}${file.id}`;
};

type ProfileFileAt = {
  readonly scope: "global" | "workspace";
  readonly workspace?: string;
  readonly id: string;
};
type RepositoryTarget = {
  readonly scope: "repository";
  readonly repository: string;
  readonly id: string;
};
export type ProfileFileApi = {
  readonly writeFile: (
    file: ProfileFileAt & { readonly text: string },
  ) => Promise<{ files: readonly { id: string; scope: string; workspace?: string; label?: string }[] }>;
  readonly deleteFile: (ref: ProfileFileAt) => Promise<unknown>;
  readonly writeRepositoryFile: (
    changeId: ChangeId,
    file: { readonly repository: string; readonly id: string; readonly text: string },
  ) => Promise<{
    repositories: readonly { repository: string; files: readonly { id: string; label?: string }[] }[];
  }>;
  readonly deleteRepositoryFile: (
    changeId: ChangeId,
    ref: { readonly repository: string; readonly id: string },
  ) => Promise<unknown>;
};

export type ProfileTarget = { readonly sub: "write" | "delete" } & (ProfileFileAt | RepositoryTarget);

export const messageNumberFlag = (args: ParsedArgs, name: string): number | undefined => {
  if (!args.flags.has(name)) return undefined;
  const raw = stringFlag(args, name);
  if (raw === undefined || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new CliFailure(`--${name} needs a positive message number`, EXIT.usage);
  }
  return Number(raw);
};

export const profileTarget = (args: ParsedArgs, start = 2, noun = "profile"): ProfileTarget => {
  const [sub, id] = args.positionals.slice(start);
  if (sub !== "write" && sub !== "delete") {
    throw new CliFailure(
      sub === undefined ? `${noun} needs a command: list, write, delete` : `unknown ${noun} command: ${sub}`,
      EXIT.usage,
    );
  }
  if (id === undefined || id === "") throw new CliFailure(`${noun} ${sub} needs an id`, EXIT.usage);
  if (sub === "write" && stringFlag(args, "from") === undefined && process.stdin.isTTY === true) {
    throw new CliFailure(
      `${noun} write needs the file's text: --from <path>, or pipe it to stdin`,
      EXIT.usage,
    );
  }
  const scope = stringFlag(args, "scope");
  const workspace = stringFlag(args, "workspace");
  const repository = stringFlag(args, "repository");
  if (scope === "repository") {
    if (repository === undefined || repository === "") {
      throw new CliFailure("--scope repository needs --repository <name>", EXIT.usage);
    }
    if (workspace !== undefined) {
      throw new CliFailure("--workspace only goes with --scope workspace", EXIT.usage);
    }
    return { sub, scope: "repository", repository, id };
  }
  if (scope !== "global" && scope !== "workspace") {
    throw new CliFailure(
      scope === undefined
        ? `${noun} needs --scope global|workspace|repository`
        : `--scope takes global, workspace or repository, not ${scope}`,
      EXIT.usage,
    );
  }
  if (repository !== undefined) {
    throw new CliFailure("--repository only goes with --scope repository", EXIT.usage);
  }
  if (scope === "workspace" && (workspace === undefined || workspace === "")) {
    throw new CliFailure("--scope workspace needs --workspace <id>", EXIT.usage);
  }
  if (scope === "global" && workspace !== undefined) {
    throw new CliFailure("--workspace only goes with --scope workspace", EXIT.usage);
  }
  return { sub, scope, ...(workspace === undefined ? {} : { workspace }), id };
};

export const forceRefusal = (error: unknown): CliFailure | undefined => {
  if (!(error instanceof ClientError) || error.status !== 409) return undefined;
  const body = error.body as { needsForce?: unknown; reasons?: unknown } | undefined;
  if (!Array.isArray(body?.needsForce) || body.needsForce.length === 0) return undefined;
  const reasons = Array.isArray(body.reasons)
    ? body.reasons.flatMap((reason: unknown) => {
        const { repository, text } = (reason ?? {}) as { repository?: unknown; text?: unknown };
        if (typeof text !== "string") return [];
        return [typeof repository === "string" && repository ? `${repository}: ${text}` : text];
      })
    : [];
  const what = reasons.length
    ? reasons.join("; ")
    : `${body.needsForce.join(", ")} would discard work nobody else has`;
  return new CliFailure(`${what} — rerun with --force to discard it`, EXIT.refused);
};

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
};

const profileText = async (args: ParsedArgs, noun = "profile"): Promise<string> => {
  const from = stringFlag(args, "from");
  const text = from === undefined ? await readStdin() : await readFile(from, "utf8").catch(() => undefined);
  if (text === undefined) throw new CliFailure(`cannot read ${from ?? "stdin"}`, EXIT.usage);
  if (text.trim() === "") {
    throw new CliFailure(
      `${noun} write needs the file's text: --from <path>, or pipe it to stdin`,
      EXIT.usage,
    );
  }
  return text;
};

export const profileFileCommand = async (
  api: ProfileFileApi,
  changeId: string | undefined,
  args: ParsedArgs,
  json: boolean,
  io: Io,
  start = 2,
  noun = "profile",
): Promise<void> => {
  const { sub, ...at } = profileTarget(args, start, noun);
  if (at.scope === "repository") {
    const change = requireChange(changeId);
    const ref = { repository: at.repository, id: at.id };
    if (sub === "delete") {
      await api.deleteRepositoryFile(change, ref);
      emit(io, json, { value: at, human: (value) => `deleted ${fileKey(value)}` });
      return;
    }
    await api.writeRepositoryFile(change, { ...ref, text: await profileText(args, noun) });
    emit(io, json, { value: at, human: (value) => `wrote ${fileKey(value)}` });
    return;
  }
  const { scope, workspace, id } = at;
  if (sub === "delete") {
    await api.deleteFile(at);
    emit(io, json, { value: at, human: (value) => `deleted ${fileKey(value)}` });
    return;
  }
  const text = await profileText(args, noun);
  const answer = await api.writeFile({ ...at, text });
  const written = answer.files.find(
    (file) => file.id === id && file.scope === scope && file.workspace === workspace,
  );
  emit(io, json, {
    value: { ...at, ...(written?.label === undefined ? {} : { label: written.label }) },
    human: (value) => `wrote ${fileKey(value)}`,
  });
};

export const profileCommand = async (
  client: CorviClient,
  family: "action" | "subagent",
  changeId: string | undefined,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<void> => {
  const [sub] = args.positionals.slice(2);
  if (sub === undefined) {
    io.out(GROUP_HELP[family] ?? "");
    return;
  }
  if (sub === "list") {
    if (family === "subagent") {
      const discovery = await client.subagents.profiles(requireChange(changeId));
      emit(io, json, {
        value: discovery,
        human: (value) =>
          [
            ...value.profiles.map(
              (profile) => `${profile.key}\t${profile.harness ?? "(change default)"}\t${profile.label}`,
            ),
            ...value.skipped.map((file) => `${file.key}\t(skipped: ${file.reasons.join("; ")})`),
          ].join("\n"),
      });
      return;
    }
    const listed = await client.actions.files();
    emit(io, json, {
      value: listed,
      human: (value) =>
        value.files
          .map(
            (file) =>
              `${fileKey(file)}\t${file.label ?? ""}${file.problems === undefined ? "" : `\t${file.problems.join("; ")}`}`,
          )
          .join("\n"),
    });
    return;
  }
  await profileFileCommand(family === "action" ? client.actions : client.subagents, changeId, args, json, io);
};
