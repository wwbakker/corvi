/** The occasional configuration: profile files for actions, subagents and harnesses, the harness
 * programs, and the configured workspaces. On the CLI each stays under its own group; as tools
 * they are gathered under `setup`. */
import { Schema } from "effect";

import { CliFailure, EXIT } from "../errors.ts";
import { done, fileKey, inChange, profileFileOperations } from "./shared.ts";
import { operation } from "./types.ts";

const NoParameters = Schema.Struct({});

export const actionProfileList = operation({
  name: "action.profile.list",
  cliPath: ["action", "profile", "list"],
  audience: { agent: "setup" },
  summary: "the action files, as written (with their problems)",
  scope: "change",
  parameters: NoParameters,
  run: async ({ client }) => {
    const listed = await client.actions.files();
    // The shipped files are copied to global, where they are listed as the user's own.
    const files = listed.files.filter((file) => file.scope !== "builtin");
    return done(
      { ...listed, files },
      files
        .map(
          (file) =>
            `${fileKey(file)}\t${file.label ?? ""}${file.enabled === false ? "\t(off)" : ""}${file.problems === undefined ? "" : `\t${file.problems.join("; ")}`}`,
        )
        .join("\n"),
    );
  },
});

export const subagentProfileList = operation({
  name: "subagent.profile.list",
  cliPath: ["subagent", "profile", "list"],
  audience: { agent: "setup" },
  summary: "the subagent profiles this change can run (their keys)",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const discovery = await context.client.subagents.profiles(inChange(context));
    return done(
      discovery,
      [
        ...discovery.profiles.map(
          (profile) => `${profile.key}\t${profile.harness ?? "(change default)"}\t${profile.label}`,
        ),
        ...discovery.skipped.map((file) => `${file.key}\t(skipped: ${file.reasons.join("; ")})`),
      ].join("\n"),
    );
  },
});

const HARNESS_PROGRAMS: readonly { readonly harness: string; readonly profile: string }[] = [
  { harness: "pi", profile: "builtin:pi" },
  { harness: "opencode", profile: "builtin:opencode" },
  { harness: "claude", profile: "builtin:claude" },
  { harness: "antigravity", profile: "builtin:antigravity" },
];

export const harnessList = operation({
  name: "harness.list",
  cliPath: ["harness", "list"],
  audience: { agent: "setup" },
  summary: "the programs (pi, opencode, claude, antigravity) and their built-in profiles",
  // The same for every change: it reads neither the change nor the server's configuration.
  scope: "global",
  parameters: NoParameters,
  run: async () =>
    done(
      { harnesses: HARNESS_PROGRAMS },
      HARNESS_PROGRAMS.map((one) => `${one.harness}\t${one.profile}`).join("\n"),
    ),
});

export const harnessProfileList = operation({
  name: "harness.profile.list",
  cliPath: ["harness", "profile", "list"],
  audience: { agent: "setup" },
  summary: "the harness profiles this change can use (their keys)",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const listed = await context.client.harnessProfiles.list(inChange(context));
    return done(
      listed,
      listed.harnessProfiles
        .map(
          (harness) =>
            `${harness.key}\t${harness.harness ?? "?"}\t${harness.label}${
              harness.enabled === false ? "\t(off)" : ""
            }${harness.problem === undefined ? "" : `\t(${harness.problem})`}`,
        )
        .join("\n"),
    );
  },
});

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

export const harnessProfileShow = operation({
  name: "harness.profile.show",
  cliPath: ["harness", "profile", "show"],
  audience: { agent: "setup" },
  summary: "one harness profile's resolved view: chain, sections, warnings",
  scope: "change",
  parameters: Schema.Struct({
    key: Schema.NonEmptyString.annotate({ description: "the harness profile's key (or id)" }),
  }),
  cli: { positionals: ["key"] },
  run: async (context, params) => {
    const listed = await context.client.harnessProfiles.list(inChange(context));
    const found =
      listed.harnessProfiles.find((harness) => harness.key === params.key) ??
      listed.harnessProfiles.find((harness) => harness.id === params.key);
    if (found === undefined) throw new CliFailure(`no such harness profile: ${params.key}`, EXIT.refused);
    return done(
      found,
      found.view === undefined
        ? [`${found.key}\t${found.label}\t${found.harness ?? "?"}`, found.problem ?? "no resolved view"].join(
            "\n",
          )
        : harnessProfileViewLines(found.view).join("\n"),
    );
  },
});

export const workspaceList = operation({
  name: "workspace.list",
  cliPath: ["workspace", "list"],
  audience: { agent: "setup" },
  summary: "configured local and remote workspaces",
  scope: "global",
  parameters: NoParameters,
  run: async ({ client }) => {
    const result = await client.workspaces.list();
    return done(
      result.workspaces,
      result.workspaces
        .map((ws) => `${ws.id}\t${ws.name}\t${ws.remote ? `remote (${ws.remote.url})` : "local"}`)
        .join("\n"),
    );
  },
});

export const [actionProfileWrite, actionProfileDelete] = profileFileOperations({
  family: "action",
  noun: "profile",
  tool: "setup",
  api: ({ client }) => client.actions,
});
export const [subagentProfileWrite, subagentProfileDelete] = profileFileOperations({
  family: "subagent",
  noun: "profile",
  tool: "setup",
  api: ({ client }) => client.subagents,
});
export const [harnessProfileWrite, harnessProfileDelete] = profileFileOperations({
  family: "harness",
  noun: "harness profile",
  tool: "setup",
  api: ({ client }) => client.harnessProfiles,
});

export const SETUP_OPERATIONS = [
  actionProfileList,
  actionProfileWrite,
  actionProfileDelete,
  subagentProfileList,
  subagentProfileWrite,
  subagentProfileDelete,
  harnessList,
  harnessProfileList,
  harnessProfileShow,
  harnessProfileWrite,
  harnessProfileDelete,
  workspaceList,
] as const;
