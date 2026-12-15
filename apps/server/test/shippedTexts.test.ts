/** The shipped files that are copied into the user's folders: every text that ships is listed by its
 * hash, so a copy nobody edited follows the shipped one when that changes. */
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { builtinActionsDir } from "@corvi/actions/node";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import type { BuiltinCopyKind } from "@corvi/contracts/config";
import { identityOf } from "@corvi/contracts/config-files";
import { copyBuiltins } from "../src/settings/server/builtinCopies.ts";
import { SHIPPED_TEXTS } from "../src/settings/server/shippedTexts.ts";
import { configPath } from "../src/workspace/server/index.ts";
import { runEffect, testTempDir } from "./helpers.ts";

const own = await testTempDir("shipped-texts");
process.env.CORVI_CONFIG = join(own, "config.json");
await writeFile(configPath(), "{}");

const SHIPPED: Readonly<Record<BuiltinCopyKind, string>> = {
  actions: builtinActionsDir(),
  "workflow-templates": builtinWorkflowTemplatesDir(),
  "workflow-steps": builtinWorkflowStepsDir(),
  subagents: builtinSubagentProfilesDir(),
};
const KINDS = Object.keys(SHIPPED) as readonly BuiltinCopyKind[];

/** A kind's shipped files by their id: the name without its type's extension. */
const shippedFiles = async (kind: BuiltinCopyKind): Promise<ReadonlyMap<string, string>> =>
  new Map(
    (await readdir(SHIPPED[kind])).flatMap((file) => {
      const id = identityOf(file);
      return id === undefined ? [] : [[id, file] as const];
    }),
  );

test("every shipped text is listed, so a later change of it reaches the copies nobody edited", async () => {
  const missing: string[] = [];
  for (const kind of KINDS) {
    const dir = SHIPPED[kind];
    const files = await shippedFiles(kind);
    expect(files.size, `no shipped ${kind} in ${dir}`).toBeGreaterThan(0);
    for (const [id, file] of files) {
      const hash = createHash("sha256")
        .update(await readFile(join(dir, file), "utf8"))
        .digest("hex");
      if (SHIPPED_TEXTS[kind][id]?.includes(hash) !== true) {
        missing.push(`${kind}/${file} changed: append "${hash}" to SHIPPED_TEXTS["${kind}"]["${id}"]`);
      }
    }
  }
  expect(
    missing,
    "In apps/server/src/settings/server/shippedTexts.ts. Append: keep the hashes already on main, or untouched copies of those texts are never updated.",
  ).toEqual([]);
});

test("an untouched copy of every earlier shipped text is updated; an edited one is kept", async () => {
  // Texts exactly as they shipped before, kept as fixtures: `shipped-before/<kind>/<id>/<name>`.
  const before = join(import.meta.dir, "fixtures", "shipped-before");
  for (const kind of KINDS) {
    const dir = SHIPPED[kind];
    const files = await shippedFiles(kind);
    const copyDirs = [join(own, kind), join(own, "workspaces", "ws", kind)];
    for (const copyDir of copyDirs) await mkdir(copyDir, { recursive: true });
    // A kind whose shipped files never changed has no fixtures.
    for (const id of await readdir(join(before, kind)).catch(() => [])) {
      const file = files.get(id);
      if (file === undefined) throw new Error(`no shipped ${kind} file ${id}`);
      const shipped = await readFile(join(dir, file), "utf8");
      const copies = copyDirs.map((copyDir) => join(copyDir, file));
      for (const name of await readdir(join(before, kind, id))) {
        const earlier = await readFile(join(before, kind, id, name), "utf8");
        expect(earlier).not.toBe(shipped);
        for (const [text, after] of [
          [earlier, shipped],
          // One the user edited is theirs, and stays.
          [`${earlier}# Mine.\n`, `${earlier}# Mine.\n`],
        ] as const) {
          for (const copy of copies) await writeFile(copy, text);
          await runEffect(copyBuiltins);
          for (const copy of copies) expect(await readFile(copy, "utf8"), `${name} at ${copy}`).toBe(after);
        }
      }
    }
  }
});
