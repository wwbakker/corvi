/** The version of Bun is said once, in `.tool-versions`, every action of CI is pinned, and its filters on paths match. */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const workflows = readdirSync(join(root, ".github/workflows")).map((name) =>
  read(`.github/workflows/${name}`),
);
const countOf = (pattern: RegExp): number => workflows.join("\n").match(pattern)?.length ?? 0;

test("CI reads the version of Bun from .tool-versions, which is one that package.json allows", () => {
  expect(countOf(/^\s*bun-version:/gm)).toBe(0);
  expect(countOf(/uses: oven-sh\/setup-bun@/g)).toBeGreaterThan(0);
  expect(countOf(/^\s*bun-version-file: \.tool-versions$/gm)).toBe(countOf(/uses: oven-sh\/setup-bun@/g));
  const pinned = /^bun (\d+\.\d+\.\d+)$/m.exec(read(".tool-versions"))?.[1] ?? "";
  const { engines } = JSON.parse(read("package.json")) as { engines: { bun: string } };
  expect(Bun.semver.satisfies(pinned, engines.bun)).toBe(true);
  expect(read("offload.Dockerfile")).toContain(`oven/bun:${pinned} `);
});

// A tag can be moved to other code without a commit here. The release beside it is for Dependabot and for who reads it.
test("every action is named by its commit, with the release beside it", () => {
  const uses = workflows.flatMap((text) =>
    text
      .split("\n")
      .filter((line) => /^\s*(- )?uses:/.test(line))
      .map((line) => line.trim().replace(/^- /, "")),
  );
  expect(uses.length).toBeGreaterThan(0);
  expect(
    uses.filter((line) => !/^uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line)),
  ).toEqual([]);
});

// A filter that matches nothing any more, after a rename, only means that the workflow is not started.
test("each path that starts the macOS workflow in a pull request is of a file that exists", () => {
  const { on } = Bun.YAML.parse(read(".github/workflows/macos.yml")) as {
    on: { pull_request: { paths: string[] } };
  };
  const { paths } = on.pull_request;
  expect(paths.length).toBeGreaterThan(0);
  const matches = (path: string): boolean =>
    !new Bun.Glob(path).scanSync({ cwd: root, dot: true }).next().done;
  expect(paths.filter((path) => !matches(path))).toEqual([]);
});
