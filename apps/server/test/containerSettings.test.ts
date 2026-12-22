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
 * Where terminals run and the values of the container profiles' variables, as settings: resolved
 * down the chain, checked at save, and kept from the page. The profiles themselves are files
 * (`containerProfiles.test.ts`).
 */

test("a workspace's runner is laid over Global's field by field, and its variables by name", () => {
  const global = {
    ...runtimeConfig(),
    runner: { backend: "container" as const, container: "node" },
    containerVariables: { NPM_TOKEN: "global", RUST_LOG: "info" },
  };
  const none = settingsFor(global, { id: "w", name: "W" }, ENV_OVERRIDES);
  expect(none.runner).toEqual({ backend: "container", container: "node" });
  expect(none.containerVariables).toEqual({ NPM_TOKEN: "global", RUST_LOG: "info" });

  const own = settingsFor(
    global,
    {
      id: "w",
      name: "W",
      settings: { runner: { container: "rust" }, containerVariables: { NPM_TOKEN: "workspace" } },
    },
    ENV_OVERRIDES,
  );
  expect(own.runner).toEqual({ backend: "container", container: "rust" });
  expect(own.containerVariables).toEqual({ NPM_TOKEN: "workspace", RUST_LOG: "info" });

  const host = settingsFor(
    global,
    { id: "w", name: "W", settings: { runner: { backend: "host" } } },
    ENV_OVERRIDES,
  );
  expect(host.runner.backend).toBe("host");
});

test("the variables are masked for the page at both scopes, names kept", () => {
  const stored = {
    containerVariables: { NPM_TOKEN: "global-secret" },
    workspaces: [
      { id: "w", name: "W", settings: { containerVariables: { NPM_TOKEN: "workspace-secret" } } },
      { id: "plain", name: "Plain" },
    ],
  };
  const shown = redactContainerSecrets(stored);
  expect(JSON.stringify(shown)).not.toContain("secret");
  expect(shown.containerVariables).toEqual({ NPM_TOKEN: MASK });
  expect(shown.workspaces?.[0]?.settings?.containerVariables).toEqual({ NPM_TOKEN: MASK });
  expect(shown.workspaces?.[1]).toEqual({ id: "plain", name: "Plain" });
  // The stored value is untouched.
  expect(stored.containerVariables.NPM_TOKEN).toBe("global-secret");
});

test("the profiles an earlier version kept in the settings, with their values, never reach the page", () => {
  const old = { env: { NPM_TOKEN: "old-secret" }, image: "node:24" };
  const stored = {
    containers: { node: old },
    containerVariables: { RUST_LOG: "info" },
    workspaces: [
      {
        id: "w",
        name: "W",
        settings: { containers: { node: old }, containerVariables: { RUST_LOG: "debug" } },
      },
    ],
  };
  const shown = redactContainerSecrets(stored);
  expect(JSON.stringify(shown)).not.toContain("secret");
  expect(shown).not.toHaveProperty("containers");
  expect(shown.workspaces?.[0]?.settings).not.toHaveProperty("containers");
  expect(shown.workspaces?.[0]?.settings?.containerVariables).toEqual({ RUST_LOG: MASK });
});

test("a mask handed back keeps what is stored, in its own scope only", () => {
  const stored = {
    containerVariables: { NPM_TOKEN: "global-secret", OLD: "gone" },
    workspaces: [{ id: "w", name: "W", settings: { containerVariables: { NPM_TOKEN: "ws-secret" } } }],
  };
  const next = {
    // Kept, replaced, and a mask with nothing behind it.
    containerVariables: { NPM_TOKEN: MASK, FRESH: "typed", NEVER: MASK },
    workspaces: [
      { id: "w", name: "W", settings: { containerVariables: { NPM_TOKEN: MASK } } },
      // Another workspace's mask is not answered from this one.
      { id: "x", name: "X", settings: { containerVariables: { NPM_TOKEN: MASK } } },
    ],
  };
  const kept = keepStoredContainerSecrets(next, stored);
  expect<unknown>(kept.containerVariables).toEqual({ NPM_TOKEN: "global-secret", FRESH: "typed" });
  expect(kept.workspaces[0]?.settings.containerVariables).toEqual({ NPM_TOKEN: "ws-secret" });
  expect<unknown>(kept.workspaces[1]?.settings.containerVariables).toEqual({});
});

test("a runner and a variable that cannot be read are refused at save, by name", () => {
  expect(
    problems({ runner: { backend: "container", container: "node" }, containerVariables: { NPM_TOKEN: "x" } }),
  ).toEqual([]);
  expect(problems({ runner: { backend: "vm" } as never })).toEqual([
    "runner must name a worker or a selector, a backend (host or container) and a container profile",
  ]);
  expect(problems({ containerVariables: { "NOT A NAME": "x" } })).toEqual([
    'containerVariables: "NOT A NAME" is not an environment variable name',
  ]);
  // A workspace's own are checked the same, and say where.
  expect(
    problems({ workspaces: [{ id: "w", name: "W", settings: { runner: { backend: "vm" } as never } }] })[0],
  ).toContain("runner must name");
});

test("a pool that cannot hold is refused at save, by name", () => {
  const pool = { name: "host", target: { backend: "host" as const }, active: 1, total: 2 };
  expect(problems({ pools: [pool, { ...pool, name: "mac", target: { worker: "mac" } }] })).toEqual([]);
  expect(problems({ pools: [pool, pool] })).toEqual(['the pool "host" is named twice']);
  expect(problems({ pools: [{ ...pool, name: " " }] })).toEqual(["pool 1 needs a name"]);
  expect(problems({ pools: [{ ...pool, active: 3 }] })).toEqual([
    'the pool "host" lets more sessions work (3) than live (2)',
  ]);
  expect(problems({ pools: [{ ...pool, active: 0 }] })[0]).toContain("whole numbers, at least 1");
  expect(problems({ pools: [{ ...pool, target: { worker: "mac", selector: { os: "darwin" } } }] })).toEqual([
    'the pool "host" names both a worker and labels: choose one',
  ]);
  expect(problems({ pools: [{ ...pool, target: { backend: "host", container: "node" } }] })).toEqual([
    'the pool "host" names a container profile, and its backend says host',
  ]);
  expect(problems({ poolCooldownSeconds: -1 })).toEqual([
    "poolCooldownSeconds must be a whole number, 0 or more",
  ]);
});
