/** The occasional configuration: the script and prompt files, the subagent profiles, the harness
 * programs, and the configured workspaces. The files themselves are edited as files. On the CLI each stays under its own group; as tools
 * they are gathered under `setup`. */
import { Schema } from "effect";

import { ChangeId } from "@corvi/contracts/changes";
import type { PoolStatusDto, QueuedWorkDto } from "@corvi/contracts/pools";

import { CliFailure, EXIT } from "../errors.ts";
import { configFileList, done, inChange } from "./shared.ts";
import { operation } from "./types.ts";

const NoParameters = Schema.Struct({});

export const scriptFileList = configFileList({
  name: "script.files",
  cliPath: ["script", "files"],
  noun: "script",
  types: ["script"],
});

export const promptFileList = configFileList({
  name: "prompt.files",
  cliPath: ["prompt", "files"],
  noun: "prompt",
  types: ["prompt"],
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

export const harnessList = operation({
  name: "harness.list",
  cliPath: ["harness", "list"],
  audience: { agent: "setup" },
  summary: "the harnesses (the programs a pane runs), their built-in profiles, and which can run here",
  // The same for every change: the server's own harnesses, on its machine, as the global settings
  // turn them on or off.
  scope: "global",
  parameters: NoParameters,
  run: async (context) => {
    const catalog = await context.client.harnessProfiles.harnesses();
    return done(
      catalog,
      catalog.harnesses
        .map(
          (one) =>
            `${one.id}\t${one.builtinProfile}\t${one.label}${one.default ? "\t(default)" : ""}${
              one.unavailable === undefined ? "" : `\t(${one.unavailable})`
            }`,
        )
        .concat(catalog.defaultNote === undefined ? [] : [catalog.defaultNote])
        .join("\n"),
    );
  },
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
            }${harness.hidden === true ? "\t(hidden by the workspace's copy)" : ""}${harness.unavailable === undefined ? "" : `\t(${harness.unavailable})`}${
              harness.problem === undefined ? "" : `\t(${harness.problem})`
            }`,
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
    const lines =
      found.view === undefined
        ? [`${found.key}\t${found.label}\t${found.harness ?? "?"}`, found.problem ?? "no resolved view"]
        : harnessProfileViewLines(found.view);
    // Resolved or not, a profile whose harness cannot run here says why.
    return done(
      found,
      [...lines, ...(found.unavailable === undefined ? [] : [`cannot run: ${found.unavailable}`])].join("\n"),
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

export const workerList = operation({
  name: "worker.list",
  cliPath: ["worker", "list"],
  audience: { agent: "setup" },
  summary: "the workers a terminal, a script or a subagent can run on, and the backends each has",
  scope: "global",
  parameters: NoParameters,
  run: async ({ client }) => {
    const workers = await client.terminals.workers();
    return done(
      workers,
      workers
        .map(
          (worker) =>
            `${worker.name}\t${worker.connected ? "connected" : "unreachable"}\t${worker.backends.join(", ")}${
              worker.runtime === undefined ? "" : ` (${worker.runtime})`
            }\t${worker.sessions} session(s)`,
        )
        .join("\n"),
    );
  },
});

/** One pool: how full it is, what holds its slots, and what waits. */
const poolLines = (pool: PoolStatusDto): string[] => [
  `${pool.name}\t${pool.active} of ${pool.activeLimit} working, ${pool.total} of ${pool.totalLimit} open${
    pool.queue.length === 0 ? "" : `, ${pool.queue.length} waiting`
  }${pool.stuck ? "; cannot move by itself: nothing in it works" : ""}`,
  ...pool.sessions.map(
    (session) =>
      `  ${session.active ? "working" : "open"}\t${session.kind}\t${session.change}\t${session.label}${
        session.coolingUntil === undefined ? "" : `\t(holds its slot until ${session.coolingUntil})`
      }`,
  ),
  ...pool.queue.map(queuedLine),
];

const queuedLine = (item: QueuedWorkDto): string =>
  `  waiting\t${item.kind}\t${item.change}\t${item.label}\tsince ${item.queuedAt}${
    item.problem === undefined ? "" : `\tcannot start: ${item.problem}`
  }`;

export const workerPools = operation({
  name: "worker.pools",
  cliPath: ["worker", "pools"],
  audience: { agent: "setup" },
  summary: "the workspace's worker pools: how many work and are open in each, and what waits for a slot",
  scope: "global",
  parameters: Schema.Struct({
    workspace: Schema.optionalKey(Schema.String).annotate({
      description: "the workspace's id (default: the change's own, else the default workspace)",
    }),
  }),
  run: async (context, params) => {
    const { client, role } = context;
    const workspace =
      params.workspace ??
      (role.role === "change"
        ? (await client.changes.read(ChangeId.make(role.changeId))).workspace
        : role.role === "orchestrator"
          ? role.workspace
          : undefined);
    const { pools, unplaced } = await client.pools.read(workspace);
    return done(
      { pools, unplaced },
      pools.length + unplaced.length === 0
        ? "no pools: nothing limits how many sessions run (Settings › Workers sets them)"
        : [
            ...pools.flatMap(poolLines),
            ...(unplaced.length === 0 ? [] : ["in no pool", ...unplaced.map(queuedLine)]),
          ].join("\n"),
    );
  },
});

export const SETUP_OPERATIONS = [
  scriptFileList,
  promptFileList,
  subagentProfileList,
  harnessList,
  harnessProfileList,
  harnessProfileShow,
  workspaceList,
  workerList,
  workerPools,
] as const;
