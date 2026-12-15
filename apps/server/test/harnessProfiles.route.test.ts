import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import type {
  HarnessProfileChoicesResponseDto,
  HarnessProfileListResponseDto,
} from "@corvi/contracts/harness-profiles";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

/**
 * The harness profile routes over a running server: a change's list with and without the
 * generated views (`views=0`, what the selectors read), the wire's refusals, and the choices the
 * wizard offers — a profile whose chain does not resolve listed with the reason, which is what the
 * wizard disables it by. The generator and discovery are pinned in `harnesses.test.ts`; the pages
 * that show them are the UI's page test (`packages/ui-corvi/test/harnesses.page.test.ts`).
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

const CHANGE = "PAGE-harnesses";

/** A new file in the default workspace, made through the file API as the Configuration view makes one. */
const create = async (file: string, content: string): Promise<void> => {
  const written = await fetch(`${url}/api/files/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ root: { _tag: "workspace", workspace: "default" }, file, content }),
  });
  expect(written.status).toBe(200);
};

beforeAll(async () => {
  tmp = await testTempDir("harness-profiles-route");
  ({ server, url } = await startTestServer(tmp));
  await create(
    "harnesses/review-env.harness.md",
    "---\nlabel: Review environment\nbasedOnHarnessProfile: pi-bare\n---\nnotes\n",
  );
  await create(
    "harnesses/bad-env.harness.md",
    "---\nlabel: Bad environment\nbasedOnHarnessProfile: missing\n---\n",
  );
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: CHANGE, title: "Harness profile page", state: "Ideation" }),
  });
  expect(created.status).toBe(201);
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

const list = async (query: string): Promise<HarnessProfileListResponseDto> =>
  (await (
    await fetch(`${url}/api/changes/${CHANGE}/harness-profiles${query}`)
  ).json()) as HarnessProfileListResponseDto;

test("views=0 leaves the generated views out, and the full list carries them", async () => {
  // Selectors do not pay for a generated plan.
  expect((await list("?views=0")).harnessProfiles.every((harness) => harness.view === undefined)).toBe(true);
  const full = await list("");
  const review = full.harnessProfiles.find((harness) => harness.id === "harnesses/review-env");
  expect(review?.view?.chain.map((link) => link.id)).toEqual(["harnesses/review-env", "pi-bare", "pi"]);
});

test("a relative repository or a workspace outside the config is refused at the wire", async () => {
  // Not turned into an empty key segment, nor joined into a path.
  expect((await fetch(`${url}/api/harness-profiles?repository=relative`)).status).toBe(400);
  expect((await fetch(`${url}/api/harness-profiles?workspace=../../anything`)).status).toBe(400);
});

test("the wizard's choices list a profile whose chain does not resolve, with the reason", async () => {
  const choices = (await (
    await fetch(`${url}/api/harness-profiles?workspace=default`)
  ).json()) as HarnessProfileChoicesResponseDto;
  const bad = choices.harnessProfiles.find((harness) => harness.id === "harnesses/bad-env");
  expect(bad?.label).toBe("Bad environment");
  expect(bad?.problem).toContain("missing");
  expect(
    choices.harnessProfiles.find((harness) => harness.id === "harnesses/review-env")?.problem,
  ).toBeUndefined();
});
