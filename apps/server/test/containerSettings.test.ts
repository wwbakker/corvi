import { expect, test } from "bun:test";
import { settingsFor } from "@corvi/configuration/settings";

import {
  keepStoredContainerSecrets,
  redactContainerSecrets,
} from "../src/settings/server/containerSecrets.ts";
import { MASK } from "../src/settings/server/secrets.ts";
import { ENV_OVERRIDES } from "../src/settings/server/legacySettings.ts";
import { problems } from "../src/settings/server/settings.ts";
import { runtimeConfig } from "../src/workspace/server/index.ts";

/**
 * Where terminals run and the container profiles, as settings: resolved down the chain, checked at
 * save, and with a profile's variables kept from the page.
 */

test("a workspace's runner is laid over Global's field by field, and its profiles by name", () => {
  const global = {
    ...runtimeConfig(),
    runner: { backend: "container" as const, container: "node" },
    containers: { node: { image: "node:24" }, rust: { image: "rust:1" } },
  };
  const none = settingsFor(global, { id: "w", name: "W" }, ENV_OVERRIDES);
  expect(none.runner).toEqual({ backend: "container", container: "node" });
  expect(Object.keys(none.containers)).toEqual(["node", "rust"]);

  const own = settingsFor(
    global,
    {
      id: "w",
      name: "W",
      settings: { runner: { container: "rust" }, containers: { node: { image: "node:22" } } },
    },
    ENV_OVERRIDES,
  );
  expect(own.runner).toEqual({ backend: "container", container: "rust" });
  expect(own.containers).toEqual({ node: { image: "node:22" }, rust: { image: "rust:1" } });

  const host = settingsFor(
    global,
    { id: "w", name: "W", settings: { runner: { backend: "host" } } },
    ENV_OVERRIDES,
  );
  expect(host.runner.backend).toBe("host");
});

test("a profile's variables are masked for the page at both scopes, names kept", () => {
  const stored = {
    containers: { node: { image: "node:24", env: { NPM_TOKEN: "global-secret" } }, bare: {} },
    workspaces: [
      { id: "w", name: "W", settings: { containers: { node: { env: { NPM_TOKEN: "workspace-secret" } } } } },
      { id: "plain", name: "Plain" },
    ],
  };
  const shown = redactContainerSecrets(stored);
  expect(JSON.stringify(shown)).not.toContain("secret");
  expect(shown.containers.node.env).toEqual({ NPM_TOKEN: MASK });
  expect(shown.containers.bare).toEqual({});
  expect(shown.workspaces[0]?.settings?.containers.node.env).toEqual({ NPM_TOKEN: MASK });
  expect(shown.workspaces[1]).toEqual({ id: "plain", name: "Plain" });
  // The stored value is untouched.
  expect(stored.containers.node.env.NPM_TOKEN).toBe("global-secret");
});

test("a mask handed back keeps what is stored, in its own profile and scope only", () => {
  const stored = {
    containers: { node: { env: { NPM_TOKEN: "global-secret", OLD: "gone" } } },
    workspaces: [
      { id: "w", name: "W", settings: { containers: { node: { env: { NPM_TOKEN: "ws-secret" } } } } },
    ],
  };
  const next = {
    containers: {
      // Kept, replaced, and a mask with nothing behind it.
      node: { env: { NPM_TOKEN: MASK, FRESH: "typed", NEVER: MASK } },
      // A profile of another name does not get this one's value.
      other: { env: { NPM_TOKEN: MASK } },
    },
    workspaces: [
      { id: "w", name: "W", settings: { containers: { node: { env: { NPM_TOKEN: MASK } } } } },
      // Another workspace's mask is not answered from this one.
      { id: "x", name: "X", settings: { containers: { node: { env: { NPM_TOKEN: MASK } } } } },
    ],
  };
  const kept = keepStoredContainerSecrets(next, stored);
  expect<unknown>(kept.containers.node.env).toEqual({ NPM_TOKEN: "global-secret", FRESH: "typed" });
  expect<unknown>(kept.containers.other.env).toEqual({});
  expect(kept.workspaces[0]?.settings.containers.node.env).toEqual({ NPM_TOKEN: "ws-secret" });
  expect<unknown>(kept.workspaces[1]?.settings.containers.node.env).toEqual({});
});

test("a runner and a profile that cannot be read are refused at save, by name", () => {
  expect(problems({ runner: { backend: "container", container: "node" }, containers: { node: {} } })).toEqual(
    [],
  );
  expect(problems({ runner: { backend: "vm" } as never })).toEqual([
    "runner must name a worker or a selector, a backend (host or container) and a container profile",
  ]);
  expect(problems({ containers: { blank: { image: " " }, nowhere: { containerfile: "" } } })).toEqual([
    `container profile "blank" needs its image's name`,
    `container profile "nowhere" needs its Containerfile's path`,
  ]);
  const found = problems({
    containers: {
      both: { image: "node:24", containerfile: "/c/Containerfile" },
      relative: { containerfile: "containers/Containerfile" },
      mounts: { mounts: [{ source: "cache" }, { source: "~/ok", target: "inside" }] },
      env: { env: { "NOT A NAME": "x" } },
    },
  });
  expect(found).toEqual([
    'container profile "both" names an image and a Containerfile: it is one or the other',
    'container profile "relative": containerfile must be an absolute path',
    'container profile "mounts": a mount\'s source must be an absolute path',
    'container profile "mounts": a mount\'s target must be an absolute path',
    'container profile "env": "NOT A NAME" is not an environment variable name',
  ]);
  expect(problems({ containers: { node: { ports: [70000] } } as never })).toEqual([
    "containers must be an object of container profiles, by name",
  ]);
  // A workspace's own are checked the same, and say where.
  expect(
    problems({ workspaces: [{ id: "w", name: "W", settings: { runner: { backend: "vm" } as never } }] })[0],
  ).toContain("runner must name");
});
