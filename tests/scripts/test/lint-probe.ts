/** Lints a piece of code as if it were a file of the repository. */
import { expect } from "bun:test";
import { dirname, join } from "node:path";
import { mkdir } from "node:fs/promises";
import config from "../../../oxlint.config.ts";
import { testTempDir } from "@corvi/test-support/temp";

const root = join(import.meta.dir, "..", "..", "..");

/** What oxlint's JSON output says, as far as it is read here. */
interface LintReport {
  readonly diagnostics: readonly { readonly code?: string }[];
  readonly number_of_files: number;
}

/** How often `rule` (`plugin(name)`, as oxlint prints it) reports `source` at `path`, a path from the
 * root, which decides what applies to it. The file is in a temporary directory with the repository's
 * configuration, whose globs are read from there. */
export const lintReports = async (rule: string, path: string, source: string): Promise<number> => {
  const dir = await testTempDir("lint-probe");
  const configPath = join(dir, ".oxlintrc.json");
  const jsPlugins = config.jsPlugins.map((plugin) => join(root, plugin));
  await Bun.write(configPath, JSON.stringify({ ...config, jsPlugins }));
  const file = join(dir, path);
  await mkdir(dirname(file), { recursive: true });
  await Bun.write(file, source);
  const oxlint = join(root, "node_modules/.bin/oxlint");
  // Its own first line asks for Node, which nothing here needs.
  const result = Bun.spawnSync([process.execPath, oxlint, "--format", "json", "--config", configPath, file], {
    cwd: dir,
  });
  expect(result.stderr.toString()).toBe("");
  const report = JSON.parse(result.stdout.toString()) as LintReport;
  // Without this, a file that is not linted reads as one without findings.
  expect(report.number_of_files).toBe(1);
  return report.diagnostics.filter((diagnostic) => diagnostic.code === rule).length;
};
