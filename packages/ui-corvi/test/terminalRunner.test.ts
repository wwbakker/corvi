import { expect, test } from "bun:test";
import type { ContainerProfileChoiceDto, RunnerChoicesDto } from "@corvi/contracts/runners";

import { environmentOptions, poolOptions, runnerBadge, runnerOfOptions } from "../src/terminals/runner.ts";

const builtin: ContainerProfileChoiceDto = {
  reference: "default",
  key: "builtin:default",
  label: "Corvi's own",
  source: "builtin",
  names: ["default", "builtin:default"],
};
const node: ContainerProfileChoiceDto = {
  reference: "node",
  key: "workspace:node",
  label: "Node with Bun",
  source: "workspace",
  sourceLabel: "Default workspace",
  names: ["node", "workspace:node"],
};

type Pool = RunnerChoicesDto["pools"][number];
const desk: Pool = { reference: "local/desk", label: "desk", local: true, connected: true, containers: true };
const mac: Pool = { reference: "7f0c/mac", label: "mac", local: false, connected: true, containers: false };

const choices = (patch: Partial<RunnerChoicesDto> = {}): RunnerChoicesDto => ({
  target: { pool: "local/desk" },
  containers: [builtin, node],
  pools: [desk, mac],
  ...patch,
});

test("a tab says where its window runs only when that is not directly on the server's own machine", () => {
  expect(runnerBadge({})).toBeUndefined();
  expect(runnerBadge({ runner: { worker: "local", backend: "container" } })).toBe("container");
  for (const container of ["default", "builtin:default"])
    expect(runnerBadge({ runner: { worker: "local", backend: "container", container } })).toBe("container");
  expect(runnerBadge({ runner: { worker: "local", backend: "container", container: "node" } })).toBe(
    "container node",
  );
  // A placement names the profile's key: the badge says its name.
  expect(
    runnerBadge({ runner: { worker: "local", backend: "container", container: "repository:api:envs/node" } }),
  ).toBe("container node");
  expect(runnerBadge({ runner: { worker: "7f0c", machine: "mac", backend: "host" } })).toBe("mac");
  expect(
    runnerBadge({ runner: { worker: "7f0c", machine: "mac", backend: "container", container: "node" } }),
  ).toBe("mac · container node");
});

test("a machine is chosen only where there are several, and this one is called so only when open on it", () => {
  expect(poolOptions(choices({ pools: [desk] }), true)).toEqual([]);
  expect(poolOptions(choices(), true)).toEqual([
    { value: "", label: "As the change says (This machine)" },
    { value: "local/desk", label: "This machine" },
    { value: "7f0c/mac", label: "mac" },
  ]);
  const heavy = { ...desk, reference: "local/heavy", label: "desk/heavy" };
  expect(poolOptions(choices({ pools: [desk, heavy] }), true)[2]?.label).toBe("This machine/heavy");
  expect(poolOptions(choices(), false)[1]?.label).toBe("desk");
  expect(poolOptions(choices({ pools: [desk, { ...mac, connected: false }] }), true)[2]?.unavailable).toBe(
    "cannot be reached",
  );
});

test("the dialog offers what the change says, directly on the machine, and a container of each profile", () => {
  expect(environmentOptions(choices())).toEqual([
    { value: "", label: "As the change says (directly on the machine)" },
    { value: "host", label: "Directly on the machine" },
    { value: "container:default", label: "In a container: Corvi's own" },
    { value: "container:node", label: "In a container: Node with Bun" },
  ]);
  expect(environmentOptions(choices({ target: { container: "node" } }))[0]?.label).toBe(
    "As the change says (in a container (node))",
  );
  // A repository's profile says whose; a reference that is a key is the choice's value.
  const theirs: ContainerProfileChoiceDto = {
    reference: "repository:api:node",
    key: "repository:api:node",
    label: "Node",
    source: "repository",
    sourceLabel: "api",
    names: ["repository:api:node"],
  };
  expect(environmentOptions(choices({ containers: [theirs] })).at(-1)).toEqual({
    value: "container:repository:api:node",
    label: "In a container: Node (api)",
  });
});

test("a container is listed where none can run too, and says why it cannot be picked", () => {
  const unavailable = (pool: string): (string | undefined)[] =>
    environmentOptions(choices(), pool).map((option) => option.unavailable);
  expect(unavailable("")).toEqual([undefined, undefined, undefined, undefined]);
  const why = "that machine runs no containers";
  expect(unavailable("7f0c/mac")).toEqual([undefined, undefined, why, why]);
});

test("two choices are the target they ask for", () => {
  expect(runnerOfOptions("", "")).toBeUndefined();
  expect(runnerOfOptions("", "host")).toEqual({ backend: "host" });
  expect(runnerOfOptions("7f0c/mac", "")).toEqual({ pool: "7f0c/mac" });
  expect(runnerOfOptions("local/heavy", "container:node")).toEqual({
    pool: "local/heavy",
    backend: "container",
    container: "node",
  });
});
