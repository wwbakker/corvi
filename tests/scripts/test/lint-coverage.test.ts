/** The explicit types that the linter asks for are asked of every TypeScript file. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import config from "../../../oxlint.config.ts";

test("every TypeScript file but the configuration at the root has the rules for types", () => {
  const globs = config.overrides
    .filter(({ rules }) => "typescript/explicit-module-boundary-types" in rules)
    .flatMap(({ files }) => files)
    .map((glob) => new Bun.Glob(glob));
  const listed = Bun.spawnSync(["git", "ls-files", "*.ts"], { cwd: join(import.meta.dir, "../../..") });
  const files = listed.stdout.toString().trim().split("\n");
  expect(files.length).toBeGreaterThan(50);
  expect(files.filter((file) => file.includes("/") && !globs.some((glob) => glob.match(file)))).toEqual([]);
});
