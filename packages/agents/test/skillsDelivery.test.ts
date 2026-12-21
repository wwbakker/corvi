/** The folder a pane's Corvi skills are handed over in: one link per skill, the harnesses' files
 * beside them, one folder per set of skills, and none when there is nothing to give. */
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readlink, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { testTempBase } from "@corvi/test-support/temp";
import { writeSkillsDelivery } from "../src/node/skillsDelivery.ts";

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const fixture = async (): Promise<{
  readonly base: string;
  readonly review: string;
  readonly docs: string;
}> => {
  const base = await mkdtemp(join(testTempBase(), "skills-delivery-"));
  made.push(base);
  const review = join(base, "config", "review");
  const docs = join(base, "config", "docs");
  for (const dir of [review, docs]) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "---\nname: x\ndescription: x\n---\n");
  }
  return { base, review, docs };
};

test("each skill is a link in skills/, beside the files the harnesses asked for", async () => {
  const { base, review, docs } = await fixture();
  const root = join(base, "deliveries");
  const dir = await Effect.runPromise(
    writeSkillsDelivery({
      root,
      skills: [
        { name: "review", path: review },
        { name: "docs", path: docs },
      ],
      files: [{ path: ".plugin/manifest.json", content: "{}\n" }],
    }),
  );
  expect(dir).toBeDefined();
  if (dir === undefined) return;
  expect((await readdir(join(dir, "skills"))).sort()).toEqual(["docs", "review"]);
  expect(await readlink(join(dir, "skills", "review"))).toBe(review);
  expect(await readFile(join(dir, ".plugin", "manifest.json"), "utf8")).toBe("{}\n");
  // Nothing half-made is left beside it.
  expect(await readdir(root)).toEqual([dir.slice(root.length + 1)]);
});

test("the same skills make the same folder; others make another, and none make none", async () => {
  const { base, review, docs } = await fixture();
  const root = join(base, "deliveries");
  const deliver = (skills: readonly { name: string; path: string }[]): Promise<string | undefined> =>
    Effect.runPromise(writeSkillsDelivery({ root, skills }));
  const first = await deliver([{ name: "review", path: review }]);
  expect(await deliver([{ name: "review", path: review }])).toBe(first);
  const both = await deliver([
    { name: "docs", path: docs },
    { name: "review", path: review },
  ]);
  expect(both).not.toBe(first);
  expect(await deliver([])).toBeUndefined();
});

test("a file that would land outside the folder is refused", async () => {
  const { base, review } = await fixture();
  const result = await Effect.runPromise(
    Effect.result(
      writeSkillsDelivery({
        root: join(base, "deliveries"),
        skills: [{ name: "review", path: review }],
        files: [{ path: "../escape.json", content: "{}" }],
      }),
    ),
  );
  expect(result._tag).toBe("Failure");
});
