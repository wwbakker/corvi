import { expect, test } from "bun:test";
import {
  WorkerId,
  type ContainerProfileChoiceDto,
  type RunnerChoicesDto,
  type WorkerInfoDto,
} from "@corvi/contracts/runners";

import { runnerBadge, runnerOfOption, runnerOptions } from "../src/terminals/runner.ts";

const local = (backends: WorkerInfoDto["backends"]): WorkerInfoDto => ({
  id: WorkerId.make("local"),
  name: "local",
  local: true,
  connected: true,
  labels: {},
  backends,
  harnesses: [],
  sessions: 0,
  differences: [],
});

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

const choices = (patch: Partial<RunnerChoicesDto> = {}): RunnerChoicesDto => ({
  target: {},
  containers: [builtin, node],
  workers: [local(["host", "container"])],
  ...patch,
});

test("a tab says where its window runs only when that is not this machine itself", () => {
  expect(runnerBadge({})).toBeUndefined();
  expect(runnerBadge({ runner: { worker: "local", backend: "container" } })).toBe("local · container");
  expect(runnerBadge({ runner: { worker: "local", backend: "container", container: "default" } })).toBe(
    "local · container",
  );
  expect(
    runnerBadge({ runner: { worker: "local", backend: "container", container: "builtin:default" } }),
  ).toBe("local · container");
  expect(runnerBadge({ runner: { worker: "local", backend: "container", container: "node" } })).toBe(
    "local · container node",
  );
  // A placement names the profile's key: the badge says its name.
  expect(
    runnerBadge({ runner: { worker: "local", backend: "container", container: "repository:api:envs/node" } }),
  ).toBe("local · container node");
  expect(runnerBadge({ runner: { worker: "mac", backend: "host" } })).toBe("mac · host");
});

test("the dialog offers what the change says, this machine, and a container of each profile", () => {
  expect(runnerOptions(choices())).toEqual([
    { value: "", label: "As the change says (this machine)" },
    { value: "host", label: "On this machine" },
    { value: "container:default", label: "In a container: Corvi's own" },
    { value: "container:node", label: "In a container: Node with Bun" },
  ]);
  expect(runnerOptions(choices({ target: { container: "node" } }))[0]?.label).toBe(
    "As the change says (this machine, in a container (node))",
  );
  expect(runnerOptions(choices({ target: { worker: "mac", backend: "container" } }))[0]?.label).toBe(
    "As the change says (mac, in a container)",
  );
  // A repository's profile says whose; a reference that is a key is the choice's value.
  expect(
    runnerOptions(
      choices({
        containers: [
          {
            reference: "repository:api:node",
            key: "repository:api:node",
            label: "Node",
            source: "repository",
            sourceLabel: "api",
            names: ["repository:api:node"],
          },
        ],
      }),
    ).at(-1),
  ).toEqual({ value: "container:repository:api:node", label: "In a container: Node (api)" });
});

test("a container is listed without a runtime too, and says why it cannot be picked", () => {
  const options = runnerOptions(choices({ workers: [local(["host"])] }));
  expect(options.filter((option) => option.unavailable !== undefined).map((option) => option.value)).toEqual([
    "container:default",
    "container:node",
  ]);
  expect(options[2]?.unavailable).toBe("no container runtime on this machine");
});

test("a choice is the target it asks for", () => {
  expect(runnerOfOption("")).toBeUndefined();
  expect(runnerOfOption("host")).toEqual({ backend: "host" });
  expect(runnerOfOption("container:node")).toEqual({ backend: "container", container: "node" });
});
