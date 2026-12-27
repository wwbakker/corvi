/** Lints a piece of code as if it were a file of the repository. */
import { expect } from "bun:test";
import { dirname, join } from "node:path";
import { mkdir } from "node:fs/promises";
import config from "../../../oxlint.config.ts";
import { runShResult, testTempDir } from "../helpers.ts";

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
  const result = await runShResult([oxlint, "--format", "json", "--config", configPath, file], dir);
  expect(result.stderr).toBe("");
  const report = JSON.parse(result.stdout) as LintReport;
  // Without this, a file that is not linted reads as one without findings.
  expect(report.number_of_files).toBe(1);
  return report.diagnostics.filter((diagnostic) => diagnostic.code === rule).length;
};
