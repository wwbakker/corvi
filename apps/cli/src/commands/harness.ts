/** `corvi harness` command group: list, profile list|show|write|delete. */
import type { CorviClient } from "@corvi/client";
import type { ParsedArgs } from "../args.ts";
import { CliFailure, EXIT } from "../errors.ts";
import { GROUP_HELP } from "../help.ts";
import { emit, profileFileCommand, requireChange, type Io } from "./shared.ts";

const HARNESS_PROGRAMS: readonly { readonly harness: string; readonly profile: string }[] = [
  { harness: "pi", profile: "builtin:pi" },
  { harness: "opencode", profile: "builtin:opencode" },
  { harness: "claude", profile: "builtin:claude" },
];

const harnessProfileViewLines = (view: {
  readonly key: string;
  readonly label: string;
  readonly harness: string;
  readonly generatedDir: string;
  readonly chain: readonly { readonly id: string }[];
  readonly sections: Readonly<
    Record<
      string,
      { readonly mode: string; readonly items: readonly { readonly name: string; readonly state: string }[] }
    >
  >;
  readonly warnings: readonly { readonly message: string }[];
}): string[] => {
  const lines = [
    `${view.key}\t${view.label}\t${view.harness}`,
    `generated: ${view.generatedDir}`,
    `chain: ${view.chain.map((link) => link.id).join(" -> ")}`,
  ];
  for (const [name, section] of Object.entries(view.sections)) {
    lines.push(
      `${name} (${section.mode}): ${section.items.map((item) => `${item.name}=${item.state}`).join(", ") || "-"}`,
    );
  }
  for (const warning of view.warnings) lines.push(`warning: ${warning.message}`);
  return lines;
};

export const harnessCommand = async (
  client: CorviClient,
  changeId: string | undefined,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<void> => {
  const sub = args.positionals[1];
  if (sub === undefined) {
    io.out(GROUP_HELP.harness ?? "");
    return;
  }
  if (sub === "list") {
    emit(io, json, {
      value: { harnesses: HARNESS_PROGRAMS },
      human: () => HARNESS_PROGRAMS.map((one) => `${one.harness}\t${one.profile}`).join("\n"),
    });
    return;
  }
  const profileSub = args.positionals[2];
  if (profileSub === undefined) {
    io.out(GROUP_HELP.harness ?? "");
    return;
  }
  if (profileSub === "list") {
    const listed = await client.harnessProfiles.list(requireChange(changeId));
    emit(io, json, {
      value: listed,
      human: (value) =>
        value.harnessProfiles
          .map(
            (harness) =>
              `${harness.key}\t${harness.harness ?? "?"}\t${harness.label}${
                harness.problem === undefined ? "" : `\t(${harness.problem})`
              }`,
          )
          .join("\n"),
    });
    return;
  }
  if (profileSub === "show") {
    const key = args.positionals[3];
    if (key === undefined || key === "") {
      throw new CliFailure("harness profile show needs a key", EXIT.usage);
    }
    const listed = await client.harnessProfiles.list(requireChange(changeId));
    const found =
      listed.harnessProfiles.find((harness) => harness.key === key) ??
      listed.harnessProfiles.find((harness) => harness.id === key);
    if (found === undefined) throw new CliFailure(`no such harness profile: ${key}`, EXIT.refused);
    emit(io, json, {
      value: found,
      human: (value) =>
        value.view === undefined
          ? [
              `${value.key}\t${value.label}\t${value.harness ?? "?"}`,
              value.problem ?? "no resolved view",
            ].join("\n")
          : harnessProfileViewLines(value.view).join("\n"),
    });
    return;
  }
  await profileFileCommand(client.harnessProfiles, changeId, args, json, io, 2, "harness profile");
};
