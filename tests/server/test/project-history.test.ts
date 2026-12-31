/** How a project stands in its history, while git hangs. No project here is shared: the news of those would hide what is missing. */
import { expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { standIn } from "../src/programs.ts";
import { suite } from "../src/suite.ts";

// The projects are looked at five times a second.
const corvi = suite("suite-project-history", { env: { CORVI_PROJECTS_MS: "200" } });
const { api } = corvi;

test("it is said not to be known while git hangs, and clients hear when git goes on", async () => {
  const { id, path } = (await api.post("/api/projects", { title: "Asked in vain" })).body;
  const history = async (): Promise<object> => (await api.get(`/api/projects/${id}`)).body.history;
  const held = join(corvi.root(), "held-read");
  await writeFile(held, "");
  await standIn(
    corvi.root(),
    "git",
    `case "$PWD" in "${path}") while [ -e "${held}" ]; do sleep 0.02; done ;; esac
exec "${Bun.which("git")}" "$@"`,
  );
  try {
    expect(await history()).toMatchObject({ unknown: true, problem: expect.stringContaining("10 seconds") });
    const stream = await corvi.events();
    await stream.next(({ event }) => event === "open");
    const before = stream.received.length;
    await rm(held);
    await stream.next(({ event }) => event === "projects", before);
    const known = await history();
    expect(known).toMatchObject({ latest: { subject: "Create Asked in vain" }, uncommitted: 0 });
    expect(known).not.toHaveProperty("unknown");
  } finally {
    await rm(held, { force: true });
    await rm(join(corvi.root(), "bin", "git"));
  }
});
