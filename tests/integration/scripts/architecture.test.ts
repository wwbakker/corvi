import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { checkArchitecture } from "../../../scripts/architecture.ts";
import { runShResult, testTempDir } from "../helpers.ts";

interface FixturePackage {
  readonly dir: string;
  readonly manifest: Record<string, unknown>;
  readonly files: Record<string, string>;
  /** Files under the package's `test/` rather than `src/`. */
  readonly tests?: Record<string, string>;
  /** Files anywhere else in the package, by path from its directory. */
  readonly elsewhere?: Record<string, string>;
}

interface FixtureGraph {
  readonly packages: Readonly<
    Record<
      string,
      {
        readonly dependsOn: readonly string[];
        readonly external?: readonly string[];
        readonly node?: boolean;
        readonly browser?: boolean;
        readonly runtime?: Readonly<Record<string, string>>;
        readonly integration?: boolean;
      }
    >
  >;
}

const contractsPackage = (
  files: Record<string, string>,
  manifest: Record<string, unknown> = {},
): FixturePackage => ({
  dir: "contracts",
  manifest: {
    name: "@corvi/contracts",
    version: "0.0.0",
    exports: { "./changes": "./src/changes.ts" },
    dependencies: { effect: "catalog:" },
    ...manifest,
  },
  files,
});

const changesPackage = (
  files: Record<string, string>,
  manifest: Record<string, unknown> = {},
): FixturePackage => ({
  dir: "changes",
  manifest: {
    name: "@corvi/changes",
    version: "0.0.0",
    exports: { ".": "./src/index.ts" },
    dependencies: { "@corvi/contracts": "workspace:*" },
    ...manifest,
  },
  files,
});

const serverPackage = (
  files: Record<string, string>,
  manifest: Record<string, unknown> = {},
): FixturePackage => ({
  dir: "server",
  manifest: {
    name: "@corvi/server",
    version: "0.0.0",
    exports: { ".": "./src/index.ts" },
    dependencies: {},
    ...manifest,
  },
  files,
});

const graph: FixtureGraph = {
  packages: {
    "@corvi/contracts": { dependsOn: [], external: ["effect"] },
    "@corvi/changes": { dependsOn: ["@corvi/contracts"] },
  },
};

const writeFixture = async (
  label: string,
  fixtureGraph: FixtureGraph,
  packages: readonly FixturePackage[],
  /** Files at the fixture's root, outside every workspace, by path from it. */
  rootFiles: Record<string, string> = {},
): Promise<string> => {
  const root = await testTempDir(`architecture-${label}`);
  await Bun.write(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture", private: true, workspaces: ["packages/*"] }, null, 2) + "\n",
  );
  await Bun.write(join(root, "architecture.json"), JSON.stringify(fixtureGraph, null, 2) + "\n");
  for (const pkg of packages) {
    const dir = join(root, "packages", pkg.dir);
    await mkdir(join(dir, "src"), { recursive: true });
    await Bun.write(join(dir, "package.json"), JSON.stringify(pkg.manifest, null, 2) + "\n");
    for (const [folder, files] of [
      ["src", pkg.files],
      ["test", pkg.tests ?? {}],
      [".", pkg.elsewhere ?? {}],
    ] as const) {
      for (const [name, contents] of Object.entries(files)) {
        const file = join(dir, folder, name);
        await mkdir(dirname(file), { recursive: true });
        await Bun.write(file, contents);
      }
    }
  }
  for (const [name, contents] of Object.entries(rootFiles)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await Bun.write(join(root, name), contents);
  }
  return root;
};

const problemsOf = async (root: string): Promise<string> => (await checkArchitecture(root)).join("\n");

test("this repository's own graph has no violations", async () => {
  expect(await checkArchitecture(resolve(import.meta.dir, "..", "..", ".."))).toEqual([]);
});

test("a declared, allowed workspace import passes", async () => {
  const root = await writeFixture("positive", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": 'import { x } from "@corvi/contracts/changes";\nexport const y = x;\n' }),
  ]);
  expect(await checkArchitecture(root)).toEqual([]);
});

test("an undeclared workspace dependency fails", async () => {
  const root = await writeFixture("undeclared", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": 'import { x } from "@corvi/contracts/changes";\n' }, { dependencies: {} }),
  ]);
  expect(await problemsOf(root)).toContain("undeclared workspace dependency");
});

test("a forbidden workspace edge fails even when declared", async () => {
  const root = await writeFixture("reverse", graph, [
    contractsPackage(
      { "changes.ts": 'import "@corvi/changes";\n' },
      { dependencies: { effect: "catalog:", "@corvi/changes": "workspace:*" } },
    ),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
  ]);
  expect(await problemsOf(root)).toContain(
    "workspace dependency not allowed: @corvi/contracts -> @corvi/changes",
  );
});

test("a module that writes change.json must import the record lock", async () => {
  const withServer: FixtureGraph = {
    packages: { ...graph.packages, "@corvi/server": { dependsOn: [], node: true } },
  };
  const root = await writeFixture("record-lock", withServer, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
    serverPackage({
      "store.ts":
        'import { writeFile } from "node:fs/promises";\nexport const w = () => writeFile("change.json", "{}");\n',
    }),
  ]);
  expect(await problemsOf(root)).toContain("writes change.json without importing the record lock");
});

test("a workspace subpath that is not exported fails", async () => {
  const root = await writeFixture("deep", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": 'import { x } from "@corvi/contracts/src/changes.ts";\n' }),
  ]);
  expect(await problemsOf(root)).toContain("deep import not exported by @corvi/contracts");
});

test("a relative import escaping the package fails", async () => {
  const root = await writeFixture("escape", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": 'import { x } from "../../contracts/src/changes.ts";\n' }),
  ]);
  expect(await problemsOf(root)).toContain("relative import escapes the package");
});

test("an undeclared external import fails", async () => {
  const root = await writeFixture("external", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": 'import "zod";\n' }),
  ]);
  expect(await problemsOf(root)).toContain("undeclared external dependency: zod");
});

test("contracts may not import a Node built-in even in its node adapter", async () => {
  const root = await writeFixture("builtin", graph, [
    contractsPackage({ "node/inside.ts": 'import "node:fs";\n' }),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
  ]);
  expect(await problemsOf(root)).toContain("may not import a Node built-in: node:fs");
});

test("a capability entrypoint may not import a Node built-in", async () => {
  const root = await writeFixture("builtin-entrypoint", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": 'import "node:fs";\n' }),
  ]);
  expect(await problemsOf(root)).toContain(
    "Node built-in imports belong in the node adapter entrypoint: node:fs",
  );
});

test("an application may import a Node built-in outside a node adapter", async () => {
  const root = await writeFixture(
    "application-node",
    { packages: { "@corvi/server": { dependsOn: [], node: true } } },
    [
      serverPackage({
        "capabilities/shell.ts": 'import { join } from "node:path";\nexport const x = join("a", "b");\n',
      }),
    ],
  );
  expect(await checkArchitecture(root)).toEqual([]);
});

test("an application without the node rule still keeps Node in its adapter", async () => {
  const root = await writeFixture("application-browser", { packages: { "@corvi/web": { dependsOn: [] } } }, [
    {
      dir: "web",
      manifest: {
        name: "@corvi/web",
        version: "0.0.0",
        exports: { ".": "./src/index.ts" },
        dependencies: {},
      },
      files: { "index.ts": 'import "node:fs";\n' },
    },
  ]);
  expect(await problemsOf(root)).toContain(
    "Node built-in imports belong in the node adapter entrypoint: node:fs",
  );
});

const uiPackage = (files: Record<string, string>): FixturePackage => ({
  dir: "ui-pane",
  manifest: {
    name: "@corvi/ui-pane",
    version: "0.0.0",
    exports: { ".": "./src/index.ts" },
    dependencies: { "@corvi/changes": "workspace:*" },
  },
  files,
});

const browserGraph: FixtureGraph = {
  packages: {
    ...graph.packages,
    "@corvi/ui-pane": { dependsOn: ["@corvi/changes"], browser: true },
  },
};

test("a ui-* package must be a browser package", async () => {
  const root = await writeFixture(
    "ui-without-browser",
    { packages: { ...browserGraph.packages, "@corvi/ui-pane": { dependsOn: ["@corvi/changes"] } } },
    [
      contractsPackage({ "changes.ts": "export const x = 1;\n" }),
      changesPackage({ "index.ts": "export const y = 1;\n" }),
      uiPackage({ "index.ts": "export const z = 1;\n" }),
    ],
  );
  expect(await problemsOf(root)).toContain(
    '@corvi/ui-pane is a UI package (ui-pane) without "browser": true',
  );
});

test("a browser package may not import a Node built-in, even under src/node", async () => {
  const root = await writeFixture("browser-builtin", browserGraph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
    uiPackage({ "index.ts": "export const z = 1;\n", "node/adapter.ts": 'import "node:fs";\n' }),
  ]);
  expect(await problemsOf(root)).toContain("a browser package may not import a Node built-in: node:fs");
});

test("a browser package may not import another workspace's Node entrypoint", async () => {
  const root = await writeFixture("browser-node-entry", browserGraph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage(
      { "index.ts": "export const y = 1;\n", "node/index.ts": "export const n = 1;\n" },
      { exports: { ".": "./src/index.ts", "./node": "./src/node/index.ts" } },
    ),
    uiPackage({
      "index.ts": 'import { y } from "@corvi/changes";\nimport { n } from "@corvi/changes/node";\n',
    }),
  ]);
  const problems = await problemsOf(root);
  expect(problems).toContain("a browser package may not import a Node entrypoint: @corvi/changes/node");
  expect(problems).not.toContain("@corvi/changes:");
  expect(problems.split("\n")).toHaveLength(1);
});

test("contracts may not import an external outside its allowlist", async () => {
  const root = await writeFixture("allowlist", graph, [
    contractsPackage(
      { "changes.ts": 'import "zod";\n' },
      { dependencies: { effect: "catalog:", zod: "^3.0.0" } },
    ),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
  ]);
  expect(await problemsOf(root)).toContain("external import not on the allowlist: zod");
});

test("a configured dependency cycle fails", async () => {
  const cyclic: FixtureGraph = {
    packages: {
      "@corvi/a": { dependsOn: ["@corvi/b"] },
      "@corvi/b": { dependsOn: ["@corvi/a"] },
    },
  };
  const root = await writeFixture("cycle", cyclic, [
    {
      dir: "a",
      manifest: { name: "@corvi/a", version: "0.0.0" },
      files: { "index.ts": "export const a = 1;\n" },
    },
    {
      dir: "b",
      manifest: { name: "@corvi/b", version: "0.0.0" },
      files: { "index.ts": "export const b = 1;\n" },
    },
  ]);
  expect(await problemsOf(root)).toContain("dependency cycle");
});

test("a rule for a package that does not exist fails", async () => {
  const root = await writeFixture(
    "phantom",
    {
      packages: {
        "@corvi/contracts": { dependsOn: [], external: ["effect"] },
        "@corvi/ghost": { dependsOn: ["@corvi/contracts"] },
      },
    },
    [contractsPackage({ "changes.ts": "export const x = 1;\n" })],
  );
  expect(await problemsOf(root)).toContain("rule for @corvi/ghost has no workspace package");
});

test("type-only and dynamic imports count as dependencies", async () => {
  const root = await writeFixture("kinds", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage(
      {
        "index.ts":
          'import type { Change } from "@corvi/contracts/changes";\nconst loaded = await import("@corvi/contracts/changes");\nexport const y = [loaded];\n',
      },
      { dependencies: {} },
    ),
  ]);
  const undeclared = (await checkArchitecture(root)).filter((problem) =>
    problem.includes("undeclared workspace dependency"),
  );
  expect(undeclared.length).toBe(2);
});

test("the CLI exits zero on this repository", async () => {
  const result = await runShResult(["bun", "scripts/architecture.ts"]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("no violations");
});

test("the CLI exits nonzero with violations", async () => {
  const root = await writeFixture("cli", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": 'import { x } from "@corvi/contracts/changes";\n' }, { dependencies: {} }),
  ]);
  const result = await runShResult(["bun", "scripts/architecture.ts", root]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("undeclared workspace dependency");
});

/** Runtime edges: the server reaching the contracts package by path rather than by import. */
const runtimeGraph = (runtime?: Record<string, string>): FixtureGraph => ({
  packages: {
    ...graph.packages,
    "@corvi/server": { dependsOn: [], node: true, ...(runtime === undefined ? {} : { runtime }) },
  },
});

const reachingServer = (source: string): readonly FixturePackage[] => [
  contractsPackage({ "changes.ts": "export const x = 1;\n" }),
  changesPackage({ "index.ts": "export const y = 1;\n" }),
  serverPackage({ "index.ts": source }),
];

test("each shape of a path into another workspace needs a runtime edge", async () => {
  const shapes = {
    literal: 'export const bin = "packages/contracts/bin/tool";\n',
    command: "export const run = `cd $ROOT && exec node packages/contracts/src/main.ts`;\n",
    join: 'import { join } from "node:path";\nexport const p = (root: string) => join(root, "packages", "contracts", "bin");\n',
    url: 'export const p = new URL("../../contracts/src", import.meta.url);\n',
    dir: 'import { join } from "node:path";\nexport const p = join(import.meta.dir, "..", "..", "contracts");\n',
    resolve:
      'import { resolve } from "node:path";\nexport const p = (root: string) => resolve(root, "packages", "contracts");\n',
    property:
      'import path from "node:path";\nexport const p = (root: string) => path.join(root, "packages", "contracts", "bin");\n',
    laterSpan: "export const p = (a: string, b: string) => `${a}/${b}/packages/contracts/bin`;\n",
  };
  for (const [label, source] of Object.entries(shapes)) {
    const root = await writeFixture(`runtime-${label}`, runtimeGraph(), reachingServer(source));
    expect(await problemsOf(root)).toContain(
      "reaches @corvi/contracts by path without a runtime edge in architecture.json",
    );
  }
});

test("a declared runtime edge passes; one with no reference left fails", async () => {
  const declared = runtimeGraph({ "@corvi/contracts": "runs its tool" });
  const used = await writeFixture(
    "runtime-declared",
    declared,
    reachingServer('export const bin = "packages/contracts/bin/tool";\n'),
  );
  expect(await checkArchitecture(used)).toEqual([]);
  const stale = await writeFixture("runtime-stale", declared, reachingServer("export const x = 1;\n"));
  expect(await problemsOf(stale)).toContain(
    "@corvi/server's runtime edge to @corvi/contracts has no path reference left",
  );
});

test("module specifiers, comments and the workspace's own paths are not runtime edges", async () => {
  const root = await writeFixture(
    "runtime-not",
    runtimeGraph(),
    reachingServer(
      [
        "// starts packages/contracts/src/main.ts",
        'export const own = "packages/server/src/index.ts";',
        'export const api = "/api/changes";',
        'export const loaded = () => import("@corvi/server/packages/contracts");',
      ].join("\n") + "\n",
    ),
  );
  expect(await problemsOf(root)).not.toContain("runtime edge");
});

test("a runtime edge to an unknown workspace fails", async () => {
  const root = await writeFixture(
    "runtime-unknown",
    runtimeGraph({ "@corvi/ghost": "haunts" }),
    reachingServer("export const x = 1;\n"),
  );
  expect(await problemsOf(root)).toContain("@corvi/server has a runtime edge to unknown @corvi/ghost");
});

test("a path into another workspace from a package's tests needs a runtime edge too", async () => {
  const root = await writeFixture("runtime-test-dir", runtimeGraph(), [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
    {
      ...serverPackage({ "index.ts": "export const z = 1;\n" }),
      tests: { "reads.test.ts": 'export const dist = "packages/contracts/dist";\n' },
    },
  ]);
  expect(await problemsOf(root)).toContain(
    "packages/server/test/reads.test.ts:1: reaches @corvi/contracts by path without a runtime edge",
  );
});

const testingServer = (source: string): readonly FixturePackage[] => [
  contractsPackage({ "changes.ts": "export const x = 1;\n" }),
  changesPackage({ "index.ts": "export const y = 1;\n" }),
  { ...serverPackage({ "index.ts": "export const z = 1;\n" }), tests: { "fixture.test.ts": source } },
];

test("a package test's join under a temp directory or a parameter is a fixture, not a reach", async () => {
  const shapes = {
    parameter:
      'import { join } from "node:path";\nexport const p = (checkout: string) => join(checkout, "packages", "contracts", "bin");\n',
    temp: 'import { mkdtempSync } from "node:fs";\nimport { tmpdir } from "node:os";\nimport { join, resolve } from "node:path";\nconst tmp = mkdtempSync(join(tmpdir(), "x-"));\nexport const p = resolve(tmp, "packages", "contracts");\n',
    oneString:
      'import { join } from "node:path";\nexport const p = (tmp: string) => join(tmp, "packages/contracts/bin");\n',
    // Another function's rooted `root` is not this one's.
    sibling:
      'import { mkdtempSync } from "node:fs";\nimport { join } from "node:path";\nexport const a = () => { const root = join(import.meta.dir, "..", "..", ".."); return root; };\nexport const b = () => { const root = mkdtempSync("/tmp/x-"); return join(root, "packages", "contracts", "bin"); };\n',
    shadowed:
      'import { join } from "node:path";\nconst root = join(import.meta.dir, "..", "..", "..");\nexport const p = (root: string) => join(root, "packages", "contracts", "bin");\n',
    beforeEach:
      'import { beforeEach } from "bun:test";\nimport { mkdtempSync } from "node:fs";\nimport { join } from "node:path";\nlet tmp = "";\nbeforeEach(() => { tmp = mkdtempSync("/tmp/x-"); });\nexport const p = () => join(tmp, "packages", "contracts", "bin");\n',
  };
  for (const [label, source] of Object.entries(shapes)) {
    const root = await writeFixture(`runtime-fixture-${label}`, runtimeGraph(), testingServer(source));
    expect(await problemsOf(root)).not.toContain("runtime edge");
  }
});

test("a string a package test passes to the code under test or to expect is data, not a reach", async () => {
  const own = 'import { z } from "../src/index.ts";\n';
  const bunTest = 'import { expect } from "bun:test";\n';
  const shapes = {
    argument: `${own}z("query", "packages/contracts/src/main.ts");\n`,
    nested: `${own}z([{ path: "packages/contracts/src/main.ts" }]);\n`,
    template: `${own}export const p = (app: string) => z(\`\${app} packages/contracts/src/main.ts\`);\n`,
    conditional: `${own}export const p = (a: boolean) => z(a ? "packages/contracts/bin" : "");\n`,
    concatenation: `${own}z("packages/contracts/bin" + "/tool");\n`,
    parentheses: `${own}z(("packages/contracts/bin"));\n`,
    asCast: `${own}z("packages/contracts/bin" as string);\n`,
    angleCast: `${own}z(<string>"packages/contracts/bin");\n`,
    satisfies: `${own}z("packages/contracts/bin" satisfies string);\n`,
    spread: `${own}z(...["packages/contracts/bin"]);\n`,
    namespace: 'import * as server from "../src/index.ts";\nserver.z("packages/contracts/src/main.ts");\n',
    selfName: 'import { z } from "@corvi/server";\nz("packages/contracts/src/main.ts");\n',
    matcher: `${bunTest}expect(1).toBe("packages/contracts/bin");\n`,
    negated: `${bunTest}expect([]).not.toEqual(["/repo/packages/contracts/bin"]);\n`,
  };
  for (const [label, source] of Object.entries(shapes)) {
    const root = await writeFixture(`runtime-data-${label}`, runtimeGraph(), testingServer(source));
    expect(await problemsOf(root)).not.toContain("runtime edge");
  }
});

test("a string a package test hands to anything else still needs a runtime edge", async () => {
  const own = 'import { z } from "../src/index.ts";\n';
  const bunTest = 'import { expect } from "bun:test";\n';
  const shapes = {
    spawn: 'Bun.spawn(["bun", "packages/contracts/src/main.ts"]);\n',
    read: 'import { readFileSync } from "node:fs";\nreadFileSync("packages/contracts/src/main.ts");\n',
    // The nearest call decides, not the one around it.
    readInsideExpect: `${bunTest}expect(Bun.file("packages/contracts/src/main.ts")).toBeDefined();\n`,
    joinInsideOwn: `${own}import { join } from "node:path";\nz(join(process.cwd(), "packages", "contracts"));\n`,
    shell: `${own}z(Bun.$\`bun packages/contracts/src/main.ts\`);\n`,
    ownResult: `${own}z().read("packages/contracts/src/main.ts");\n`,
    callback: `${own}z(() => "packages/contracts/src/main.ts");\n`,
    localHelper:
      'const run = (path: string) => Bun.spawn(["bun", path]);\nrun("packages/contracts/src/main.ts");\n',
    testHelper: 'import { run } from "./helper.ts";\nrun("packages/contracts/src/main.ts");\n',
    shadowed: `${own}export const p = (z: (path: string) => void) => z("packages/contracts/src/main.ts");\n`,
  };
  for (const [label, source] of Object.entries(shapes)) {
    const root = await writeFixture(`runtime-reach-${label}`, runtimeGraph(), testingServer(source));
    expect(await problemsOf(root)).toContain("packages/server/test/fixture.test.ts:");
    expect(await problemsOf(root)).toContain("reaches @corvi/contracts by path without a runtime edge");
  }
});

test("a package test's join from the repository root still needs a runtime edge", async () => {
  const shapes = {
    bound:
      'import { join } from "node:path";\nconst root = join(import.meta.dir, "..", "..", "..");\nexport const p = join(root, "packages", "contracts", "bin");\n',
    cwd: 'import { join } from "node:path";\nexport const p = join(process.cwd(), "packages", "contracts");\n',
    noBase: 'import { resolve } from "node:path";\nexport const p = resolve("packages", "contracts");\n',
    enclosing:
      'import { join } from "node:path";\nconst root = join(import.meta.dir, "..", "..", "..");\nexport const p = () => join(root, "packages", "contracts", "bin");\n',
  };
  for (const [label, source] of Object.entries(shapes)) {
    const root = await writeFixture(`runtime-rooted-${label}`, runtimeGraph(), testingServer(source));
    expect(await problemsOf(root)).toContain("packages/server/test/fixture.test.ts:");
    expect(await problemsOf(root)).toContain("reaches @corvi/contracts by path without a runtime edge");
  }
});

test("a package test's workspace import must be declared; a devDependency counts", async () => {
  const testing = (manifest: Record<string, unknown>): readonly FixturePackage[] => [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
    {
      ...serverPackage({ "index.ts": "export const z = 1;\n" }, manifest),
      tests: { "uses.test.ts": 'import { x } from "@corvi/contracts/changes";\nexport const used = x;\n' },
    },
  ];
  const undeclared = await writeFixture("test-import-undeclared", runtimeGraph(), testing({}));
  expect(await problemsOf(undeclared)).toContain(
    "packages/server/test/uses.test.ts:1: undeclared workspace dependency: @corvi/contracts",
  );
  const dev = await writeFixture(
    "test-import-dev",
    runtimeGraph(),
    testing({ devDependencies: { "@corvi/contracts": "workspace:*" } }),
  );
  expect(await checkArchitecture(dev)).toEqual([]);
});

test("a package test may not import another package's files by relative path", async () => {
  const root = await writeFixture("test-import-escape", runtimeGraph(), [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
    {
      ...serverPackage({ "index.ts": "export const z = 1;\n" }),
      tests: {
        "escapes.test.ts": 'import { x } from "../../contracts/src/changes.ts";\nexport const used = x;\n',
      },
    },
  ]);
  expect(await problemsOf(root)).toContain(
    "packages/server/test/escapes.test.ts:1: relative import escapes the package: ../../contracts/src/changes.ts",
  );
});

/** An integration workspace (`@corvi/integration`) declaring the contracts package and not changes,
 * with one test file in `e2e/` holding `contents`. */
const integrationFixture = (
  label: string,
  contents: string,
  rule: FixtureGraph["packages"][string] = { dependsOn: [], integration: true },
): Promise<string> =>
  writeFixture(
    label,
    { packages: { ...graph.packages, "@corvi/integration": rule } },
    [
      contractsPackage({ "changes.ts": "export const x = 1;\n" }),
      changesPackage({ "index.ts": "export const y = 1;\n" }),
      {
        dir: "integration",
        manifest: {
          name: "@corvi/integration",
          version: "0.0.0",
          devDependencies: { "@corvi/contracts": "workspace:*" },
        },
        files: {},
        elsewhere: { "e2e/run.test.ts": contents },
      },
    ],
    { "scripts/tool.ts": "export const tool = 1;\n", "docs/notes.ts": "export const notes = 1;\n" },
  );

test("an integration test may import a declared workspace's files and the repo's own files by relative path", async () => {
  const root = await integrationFixture(
    "integration-allowed",
    [
      'import { x } from "../../contracts/src/changes.ts";',
      'import { tool } from "../../../scripts/tool.ts";',
      // A path into a declared workspace needs no runtime edge: the declaration already selects it.
      'export const used = [x, tool, "packages/contracts/dist"];',
      "",
    ].join("\n"),
  );
  expect(await checkArchitecture(root)).toEqual([]);
});

test("an integration test may not reach an undeclared workspace, or prose", async () => {
  const root = await integrationFixture(
    "integration-refused",
    [
      'import { y } from "../../changes/src/index.ts";',
      'import { notes } from "../../../docs/notes.ts";',
      'export const used = [y, notes, "packages/changes/dist"];',
      "",
    ].join("\n"),
  );
  const problems = await problemsOf(root);
  expect(problems).toContain(
    "packages/integration/e2e/run.test.ts:1: relative import into undeclared workspace @corvi/changes: ../../changes/src/index.ts",
  );
  expect(problems).toContain(
    "packages/integration/e2e/run.test.ts:2: relative import reaches prose or outside the repository: ../../../docs/notes.ts",
  );
  expect(problems).toContain(
    "packages/integration/e2e/run.test.ts:3: reaches @corvi/changes by path without declaring it in @corvi/integration's devDependencies",
  );
});

test("an integration workspace may not declare runtime edges: --affected does not follow them", async () => {
  const root = await integrationFixture(
    "integration-runtime",
    'export const dist = "packages/changes/dist";\n',
    {
      dependsOn: [],
      integration: true,
      runtime: { "@corvi/changes": "reads its build" },
    },
  );
  const problems = await problemsOf(root);
  expect(problems).toContain(
    "architecture.json: @corvi/integration is an integration workspace: declare what its tests reach in its devDependencies, not as runtime edges",
  );
  expect(problems).toContain(
    "reaches @corvi/changes by path without declaring it in @corvi/integration's devDependencies",
  );
});

test("a test naming a path does not keep a runtime edge alive", async () => {
  const root = await writeFixture(
    "runtime-test-only",
    runtimeGraph({ "@corvi/contracts": "runs its tool" }),
    [
      contractsPackage({ "changes.ts": "export const x = 1;\n" }),
      changesPackage({ "index.ts": "export const y = 1;\n" }),
      {
        ...serverPackage({ "index.ts": "export const z = 1;\n" }),
        tests: { "runs.test.ts": 'export const bin = "packages/contracts/bin/tool";\n' },
      },
    ],
  );
  expect(await problemsOf(root)).toContain(
    "@corvi/server's runtime edge to @corvi/contracts has no path reference left",
  );
});

test("a path belongs to the deepest workspace that holds it", async () => {
  // contracts/tools is a workspace of its own inside contracts: declaring contracts does not
  // declare it, as --affected assigns its files to it.
  const root = await writeFixture(
    "integration-nested",
    {
      packages: {
        ...graph.packages,
        "@corvi/tools": { dependsOn: [] },
        "@corvi/integration": { dependsOn: [], integration: true },
      },
    },
    [
      contractsPackage({ "changes.ts": "export const x = 1;\n" }),
      changesPackage({ "index.ts": "export const y = 1;\n" }),
      {
        dir: "integration",
        manifest: {
          name: "@corvi/integration",
          version: "0.0.0",
          devDependencies: { "@corvi/contracts": "workspace:*" },
        },
        files: {},
        elsewhere: {
          "e2e/run.test.ts":
            'import { t } from "../../contracts/tools/src/index.ts";\nexport const used = [t, "packages/contracts/tools/bin"];\n',
        },
      },
    ],
    {
      "package.json":
        JSON.stringify({
          name: "fixture",
          private: true,
          workspaces: ["packages/*", "packages/contracts/tools"],
        }) + "\n",
      "packages/contracts/tools/package.json":
        JSON.stringify({ name: "@corvi/tools", version: "0.0.0" }) + "\n",
      "packages/contracts/tools/src/index.ts": "export const t = 1;\n",
    },
  );
  const problems = await problemsOf(root);
  expect(problems).toContain(
    "packages/integration/e2e/run.test.ts:1: relative import into undeclared workspace @corvi/tools: ../../contracts/tools/src/index.ts",
  );
  expect(problems).toContain(
    "packages/integration/e2e/run.test.ts:2: reaches @corvi/tools by path without declaring it in @corvi/integration's devDependencies",
  );
});

test("import.meta.resolve of a workspace module is an import", async () => {
  const root = await writeFixture("meta-resolve", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage(
      { "index.ts": 'export const where = import.meta.resolve("@corvi/contracts/changes");\n' },
      { dependencies: {} },
    ),
  ]);
  expect(await problemsOf(root)).toContain(
    "packages/changes/src/index.ts:1: undeclared workspace dependency: @corvi/contracts",
  );
});

test("workspace patterns may name a directory itself; a manifest without a name is an error", async () => {
  const root = await writeFixture("patterns", graph, [
    contractsPackage({ "changes.ts": "export const x = 1;\n" }),
    changesPackage({ "index.ts": "export const y = 1;\n" }),
  ]);
  await Bun.write(
    join(root, "package.json"),
    JSON.stringify({
      name: "fixture",
      private: true,
      workspaces: ["packages/contracts", "packages/changes"],
    }),
  );
  expect(await checkArchitecture(root)).toEqual([]);
  await Bun.write(join(root, "packages", "changes", "package.json"), JSON.stringify({ version: "0.0.0" }));
  await expect(checkArchitecture(root)).rejects.toThrow("packages/changes/package.json has no name");
});

test("only a harness's integration names it: code elsewhere that does fails, prose and tests do not", async () => {
  const root = await writeFixture(
    "harness-names",
    { packages: { "@corvi/contracts": { dependsOn: [] } } },
    [
      {
        ...contractsPackage({
          "changes.ts": [
            "// A comment may say echo: it is prose.",
            'export const which = "echo";',
            "export const echoctlPath = `/usr/bin/${which}`;",
            'export const unrelated = "an echoing hall";',
            'export { launch } from "@corvi/echo-harness/node";',
            'export const relay = { mode: "relayd" };',
            'export const geminiCliPath = "/usr/bin/gemini";',
            "",
          ].join("\n"),
        }),
        tests: { "echo.test.ts": 'export const harness = "echo";\n' },
      },
    ],
    {
      // The implementation names its harness, and declares the names the rule looks for.
      "integrations/echo/harness/src/node/index.ts": [
        'import type { HarnessImplementation } from "@corvi/agents/harnesses";',
        'export const echo: HarnessImplementation = { id: "echo", program: "echoctl" };',
        "",
      ].join("\n"),
      // One that says what it is with `satisfies` declares its names too.
      "integrations/relay/harness/src/node/index.ts": [
        'import type { HarnessImplementation } from "@corvi/agents/harnesses";',
        'export const relay = { id: "relay", program: "relayd" } satisfies HarnessImplementation;',
        "",
      ].join("\n"),
      // A name of several words is found as those words in a row, however the code spells them.
      "integrations/gemini-cli/harness/src/node/index.ts": [
        'import type { HarnessImplementation } from "@corvi/agents/harnesses";',
        'export const gemini: HarnessImplementation = { id: "gemini-cli", program: "gemini-cli" };',
        "",
      ].join("\n"),
    },
  );
  const problems = (await checkArchitecture(root)).filter((problem) => problem.includes("names a harness"));
  expect(problems.map((problem) => problem.replace(/ names a harness.*/, ""))).toEqual([
    "packages/contracts/src/changes.ts:2: echo",
    "packages/contracts/src/changes.ts:3: echoctl",
    // A harness's package is its integration: only the registry imports it.
    "packages/contracts/src/changes.ts:5: echo",
    "packages/contracts/src/changes.ts:6: relay",
    "packages/contracts/src/changes.ts:6: relayd",
    "packages/contracts/src/changes.ts:7: gemini-cli",
  ]);
});

test("what a comment or a guide names in backticks is there: a moved file or an unknown entry fails", async () => {
  const root = await writeFixture(
    "code-references",
    { packages: { "@corvi/contracts": { dependsOn: [] } } },
    [
      {
        ...contractsPackage({
          "changes.ts": [
            "/** What `./model.ts` and `./model` hold, beside `./store/` and `./gone.ts`. */",
            "export const changes = 1; // see `../src/` and `./missing/`",
            'export const text = "a string is not a comment: `./nowhere.ts`";',
            "// `@corvi/contracts`, `@corvi/contracts/changes`, `@corvi/contracts/gone`, `@corvi/nobody/x`",
            "// A placeholder is neither: `integrations/<harness>/harness`, `@corvi/<h>-harness/node`.",
            "",
          ].join("\n"),
          "model.ts": "export const model = 1;\n",
          "view.tsx": [
            "export const f = (): number => {",
            "  const x = 1;",
            "  return x;",
            "  // at the end of a block: `./endOfBlock.ts`",
            "};",
            "export const g = (): void => {",
            "  try {",
            "    f();",
            "  } catch {",
            "    // in an empty block: `./emptyBlock.ts`",
            "  }",
            "};",
            "export const v = <div>{/* in JSX: `@corvi/contracts/jsxGone` */}// JSX text: `./text.ts`</div>;",
            "// `@corvi/contracts/camelCase` and `@corvi/contracts/styles.css`",
            "",
          ].join("\n"),
          "store/index.ts": "export const store = 1;\n",
        }),
        tests: { "changes.test.ts": "// A test names fixtures: `./fixture.ts`, `@corvi/contracts/gone`.\n" },
        elsewhere: { "AGENTS.md": "- `@corvi/contracts/changes` and `@corvi/contracts/model`.\n" },
      },
    ],
    {
      "AGENTS.md": "Start at `@corvi/contracts`.\n",
      "docs/guides/x.md": "Read `@corvi/contracts/old`; relative paths in prose are links: `./gone.ts`.\n",
      "scripts/x.ts": "// `./nothing.ts` and `@corvi/nothing`\n",
    },
  );
  expect(await checkArchitecture(root)).toEqual([
    "packages/contracts/src/changes.ts:1: `./gone.ts` names nothing next to it",
    "packages/contracts/src/changes.ts:2: `./missing/` names nothing next to it",
    "packages/contracts/src/changes.ts:4: `@corvi/contracts/gone` is not an entry @corvi/contracts exports",
    "packages/contracts/src/changes.ts:4: `@corvi/nobody/x` names no workspace",
    "packages/contracts/src/view.tsx:4: `./endOfBlock.ts` names nothing next to it",
    "packages/contracts/src/view.tsx:10: `./emptyBlock.ts` names nothing next to it",
    "packages/contracts/src/view.tsx:13: `@corvi/contracts/jsxGone` is not an entry @corvi/contracts exports",
    "packages/contracts/src/view.tsx:14: `@corvi/contracts/camelCase` is not an entry @corvi/contracts exports",
    "packages/contracts/src/view.tsx:14: `@corvi/contracts/styles.css` is not an entry @corvi/contracts exports",
    "packages/contracts/AGENTS.md:1: `@corvi/contracts/model` is not an entry @corvi/contracts exports",
    "docs/guides/x.md:1: `@corvi/contracts/old` is not an entry @corvi/contracts exports",
  ]);
});

test("a relative link in a guide names a file that exists, and a heading in it", async () => {
  const guide = [
    "# Guide",
    "[a file](other.md), [a folder](../guides/), [a heading](other.md#what-it-is-2-parts),",
    '[a repeated one](other.md#again-1), [here](#guide), [titled](other.md "Other"), [a URL](https://x.test/#y)',
    "and [a route](/settings).",
    "[gone](gone.md)",
    "[no heading](other.md#nowhere) and [none here](#nor-here)",
    "[too many](other.md#again-2) and ![a picture](../images/gone.png)",
    "Shown as code: `[x](code.md)` and ``[y](`code`.md)``.",
    "```md",
    "[x](fenced.md)",
    "## Not a heading",
    "```",
    "[a heading in code](#not-a-heading)",
    "- A list:",
    "    ```md",
    "    [x](nested.md)",
    "    ```",
    "[escaped](a%20b.md), [not an escape](50%.md), [with a picture](other.md#-pictured)",
    "[gone too](60%.md)",
    "",
  ].join("\n");
  const root = await writeFixture(
    "links",
    { packages: { "@corvi/contracts": { dependsOn: [] } } },
    [
      {
        ...contractsPackage({ "changes.ts": "// [not read](gone.md)\nexport const x = 1;\n" }),
        elsewhere: { "AGENTS.md": "[moved](../../docs/guides/moved.md)\n" },
      },
    ],
    {
      "AGENTS.md": "[the guide](docs/guides/x.md#guide)\n",
      "docs/guides/x.md": guide,
      "docs/guides/other.md":
        "# What `it` is: 2 parts\n\n## Again\n\n## [Again](x.md)\n\n## ![icon](x.png) Pictured\n",
      "docs/guides/a b.md": "",
      "docs/guides/50%.md": "",
      "docs/guides/x.png": "",
    },
  );
  expect(await checkArchitecture(root)).toEqual([
    "packages/contracts/AGENTS.md:1: the link `../../docs/guides/moved.md` names no file",
    "docs/guides/x.md:5: the link `gone.md` names no file",
    "docs/guides/x.md:6: the link `other.md#nowhere` names no heading of other.md",
    "docs/guides/x.md:6: the link `#nor-here` names no heading of this file",
    "docs/guides/x.md:7: the link `other.md#again-2` names no heading of other.md",
    "docs/guides/x.md:7: the link `../images/gone.png` names no file",
    "docs/guides/x.md:13: the link `#not-a-heading` names no heading of this file",
    "docs/guides/x.md:19: the link `60%.md` names no file",
  ]);
});
