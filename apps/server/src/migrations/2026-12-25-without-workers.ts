/** Corvi ran work in containers and on other machines for a while, in pools with limits. It does not any
 * more: every session runs on the server's machine. What those versions kept goes.
 *
 * That includes the paired devices that were such machines: a role held their tokens to one connection, and
 * there are no roles any more. */
import { rmSync } from "node:fs";
import { join } from "node:path";

import type { ConfigFile } from "@corvi/configuration/config";
import { changeDirectories, editJsonFile, entryAt, isObject, namesIn, type JsonObject } from "./files.ts";
import type { Migration } from "./migration.ts";

const SETTINGS = [
  "machines",
  "runsOn",
  "runner",
  "pools",
  "poolCooldownSeconds",
  "containerVariables",
  "containers",
];

const LOCAL = "local";

/** The last record format there was. A newer record is a newer Corvi's, and nobody else writes it. */
const LAST_FORMAT = 3;

/** The object without those keys; the same object when it has none of them. */
const without = (value: JsonObject, keys: readonly string[]): JsonObject =>
  keys.some((key) => key in value)
    ? Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)))
    : value;

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const labelOf = (value: unknown): string =>
  isObject(value) && typeof value["label"] === "string" ? value["label"] : "without a name";

const withoutHome = (record: JsonObject): JsonObject =>
  listOf(record["checkouts"]).some((spec) => isObject(spec) && "home" in spec)
    ? {
        ...record,
        checkouts: listOf(record["checkouts"]).map((spec) =>
          isObject(spec) ? without(spec, ["home"]) : spec,
        ),
      }
    : record;

/** A subagent's record without its place in a queue. Its log says it once waited: a record with an entry
 * of a kind there is no more does not read, and the subagent would be gone with its conversation. */
const withoutQueue = (record: JsonObject): JsonObject => {
  const waited = (entry: unknown): boolean => isObject(entry) && entry["kind"] === "queued";
  const log = record["log"];
  return without(
    Array.isArray(log) && log.some(waited)
      ? { ...record, log: log.filter((entry) => !waited(entry)) }
      : record,
    ["runner", "queuedAt"],
  );
};

/** The list of windows as it was before a window named its worker (version 1). A window on another
 * machine goes: nothing can reach it. */
const windowsHere = (file: JsonObject): JsonObject => {
  if (file["version"] !== 2) return file;
  const owners = isObject(file["changes"]) ? file["changes"] : {};
  const here = (value: unknown): boolean => !isObject(value) || (value["worker"] ?? LOCAL) === LOCAL;
  return {
    ...file,
    version: 1,
    changes: Object.fromEntries(
      Object.entries(owners).map(([owner, windows]) => [
        owner,
        listOf(windows)
          .filter(here)
          .map((window) =>
            isObject(window) ? without(window, ["worker", "backend", "pool", "container"]) : window,
          ),
      ]),
    ),
    closed: listOf(file["closed"])
      .filter(here)
      .map((one) => (isObject(one) ? one["id"] : one)),
  };
};

export const withoutWorkers: Migration = {
  id: "2026-12-25-without-workers",
  run: (config, { changeRoots, stateDir }, report) => {
    for (const dir of changeDirectories(changeRoots)) {
      editJsonFile(join(dir, "change.json"), (record) => {
        if (typeof record["formatVersion"] === "number" && record["formatVersion"] > LAST_FORMAT)
          return record;
        const next = withoutHome(record);
        if (next !== record)
          report(
            "A change's files were on another machine",
            `${dir}: it goes on from the copy this machine had last. What was done there since is still on that machine.`,
          );
        return without(next, ["runner"]);
      });
      const queued = join(dir, "queued-runs.json");
      if (entryAt(queued) !== undefined) {
        editJsonFile(queued, (file) => {
          for (const run of listOf(file["runs"]))
            report(
              `The script "${labelOf(run)}" was waiting for a slot and was not run`,
              `${dir}: nothing waits for a slot any more. Run it again if it is still wanted.`,
            );
          return file;
        });
        rmSync(queued);
      }
      for (const id of namesIn(join(dir, "subagents"))) {
        const session = join(dir, "subagents", id, "session.json");
        if (entryAt(session) === undefined) continue;
        editJsonFile(session, (record) => {
          if ("queuedAt" in record)
            report(
              `The subagent "${labelOf(record)}" was waiting for a slot and was not started`,
              `${dir}: nothing waits for a slot any more. Open it, or send it a message, to start it.`,
            );
          return withoutQueue(record);
        });
      }
    }

    const windows = join(stateDir, "terminal-windows.json");
    if (entryAt(windows) !== undefined) editJsonFile(windows, windowsHere);

    const { devices, workspaces, ...top } = config as JsonObject;
    return {
      ...without(top, SETTINGS),
      ...(Array.isArray(devices)
        ? { devices: devices.filter((device) => !isObject(device) || device["role"] !== "worker") }
        : {}),
      ...(Array.isArray(workspaces)
        ? {
            workspaces: workspaces.map((entry: unknown) =>
              isObject(entry) && isObject(entry["settings"])
                ? { ...entry, settings: without(entry["settings"], SETTINGS) }
                : entry,
            ),
          }
        : {}),
    } as ConfigFile;
  },
};
