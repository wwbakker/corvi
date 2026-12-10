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
import { copyBuiltins } from "../src/settings/server/builtinCopies.ts";
import { SHIPPED_TEXTS } from "../src/settings/server/shippedTexts.ts";
import { configPath } from "../src/workspace/server/index.ts";
import { runEffect, testTempDir } from "./helpers.ts";

const own = await testTempDir("shipped-texts");
process.env.CORVI_CONFIG = join(own, "config.json");
await writeFile(configPath(), "{}");

const SHIPPED: Readonly<Record<BuiltinCopyKind, { readonly dir: string; readonly extension: string }>> = {
  actions: { dir: builtinActionsDir(), extension: ".md" },
  "workflow-templates": { dir: builtinWorkflowTemplatesDir(), extension: ".yaml" },
  "workflow-steps": { dir: builtinWorkflowStepsDir(), extension: ".md" },
  subagents: { dir: builtinSubagentProfilesDir(), extension: ".md" },
};
const KINDS = Object.keys(SHIPPED) as readonly BuiltinCopyKind[];

test("every shipped text is listed, so a later change of it reaches the copies nobody edited", async () => {
  const missing: string[] = [];
  for (const kind of KINDS) {
    const { dir, extension } = SHIPPED[kind];
    const files = (await readdir(dir)).filter((name) => name.endsWith(extension));
    expect(files, `no shipped ${kind} in ${dir}`).not.toBeEmpty();
    for (const file of files) {
      const id = file.slice(0, -extension.length);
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
    const { dir, extension } = SHIPPED[kind];
    const copyDirs = [join(own, kind), join(own, "workspaces", "ws", kind)];
    for (const copyDir of copyDirs) await mkdir(copyDir, { recursive: true });
    // A kind whose shipped files never changed has no fixtures.
    for (const id of await readdir(join(before, kind)).catch(() => [])) {
      const shipped = await readFile(join(dir, `${id}${extension}`), "utf8");
      const copies = copyDirs.map((copyDir) => join(copyDir, `${id}${extension}`));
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
