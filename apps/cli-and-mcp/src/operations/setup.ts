/** The occasional configuration: the script and prompt files, the subagent profiles, the harness
 * programs, and the configured workspaces. The files themselves are edited as files. On the CLI each stays under its own group; as tools
 * they are gathered under `setup`. */
import { Schema } from "effect";

import { CliFailure, EXIT } from "../errors.ts";
import { configFileList, done, inChange } from "./shared.ts";
import { operation } from "./types.ts";

const NoParameters = Schema.Struct({});

export const actionProfileList = configFileList({
  name: "action.profile.list",
  cliPath: ["action", "profile", "list"],
  noun: "script and prompt",
  types: ["script", "prompt"],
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
    key: Schema.NonEmptyString.annotate({ description: "the harness profile's key, path or name" }),
  }),
  cli: { positionals: ["key"] },
  run: async (context, params) => {
    // A key, a path or a name, read as a reference in a file is: the server resolves it.
    const listed = await context.client.harnessProfiles.show(inChange(context), params.key);
    const [found] = listed.harnessProfiles;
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

export const SETUP_OPERATIONS = [
  actionProfileList,
  subagentProfileList,
  harnessList,
  harnessProfileList,
  harnessProfileShow,
  workspaceList,
] as const;
