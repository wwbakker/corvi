/** `bun run references` finds what a guide or a comment points at and is not there. */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testTempDir } from "@corvi/test-support/temp";
import { anchorsOf, problemsIn } from "../../../scripts/references.ts";

const problemsOf = async (path: string, text: string): Promise<readonly string[]> => {
  const root = await testTempDir("references");
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ scripts: { lint: "oxlint" } }),
    "packages/one/package.json": JSON.stringify({
      name: "@corvi/one",
      exports: { "./temp": "./src/temp.ts" },
    }),
    "packages/one/src/temp.ts": "",
    "docs/guide.md": "# The guide\n\n## What it says\n",
    [path]: text,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return problemsIn(root, Object.keys(files));
};

test("a page may point at files, headings, entries and scripts that are there", async () => {
  const page = `[guide](docs/guide.md) [part](docs/guide.md#what-it-says) [web](https://example.com/x)
\`packages/one/src/temp\`, \`packages/one/\`, \`./docs/guide.md\`, \`@corvi/one/temp\`, \`apps/<name>/src\`.
\`bun run lint\`, \`bun packages/one/src/temp.ts\` and \`bun test\`.

\`\`\`sh
bun run lint --quiet   # [no](link.md)
\`\`\`
`;
  expect(await problemsOf("README.md", page)).toEqual([]);
});

test("what only a build made is not there", async () => {
  const root = await testTempDir("references");
  writeFileSync(join(root, "package.json"), "{}");
  mkdirSync(join(root, "apps/server/out"), { recursive: true });
  writeFileSync(join(root, "apps/server/out/corvi"), "");
  writeFileSync(join(root, "README.md"), "`apps/server/out/corvi`\n");
  expect(problemsIn(root, ["package.json", "README.md"])).toEqual([
    "README.md:1: `apps/server/out/corvi` is not there",
  ]);
});

test("each kind of pointer to nothing is found, with its line", async () => {
  const page = `[gone](docs/gone.md)
[part](docs/guide.md#nowhere)
\`packages/two/src\`
\`@corvi/one/other\` \`@corvi/two\`
\`bun run lnt\`
\`\`\`sh
bun scripts/gone.ts
\`\`\`
`;
  const found = await problemsOf("README.md", page);
  expect(found.map((line) => line.split(": ")[0])).toEqual([
    "README.md:1",
    "README.md:2",
    "README.md:3",
    "README.md:4",
    "README.md:4",
    "README.md:5",
    "README.md:7",
  ]);
});

test("of code only the comments are read, and of tests nothing", async () => {
  const code = 'const path = "`docs/gone.md`";\n// See `docs/gone.md`.\n/** And `./temp.ts`. */\n';
  expect(await problemsOf("packages/one/src/other.ts", code)).toEqual([
    "packages/one/src/other.ts:2: `docs/gone.md` is not there",
  ]);
  expect(await problemsOf("apps/one/src/main.blood", "/// See `docs/gone.md`.\n")).toHaveLength(1);
  expect(await problemsOf("packages/one/test/other.test.ts", code)).toEqual([]);
});

test("a heading's anchor is as GitHub makes it", () => {
  const page = "# The `corvi` command\n## Again\n## Again\n```\n# not one\n```\n### [Linked](x.md) & more\n";
  expect([...anchorsOf(page)]).toEqual(["the-corvi-command", "again", "again-1", "linked--more"]);
});
