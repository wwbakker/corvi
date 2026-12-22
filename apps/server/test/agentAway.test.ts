import { expect, test } from "bun:test";

import { HARNESSES } from "../src/harnesses/registry.ts";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { agentRunsAway, refuseAgentAway } from "../src/terminals/server/windows.ts";

type Placed = Parameters<typeof refuseAgentAway>[0];
const placed = (worker: string): Placed => ({ backend: "host", worker }) as Placed;

test("every agent Corvi offers runs on a worker of another machine", async () => {
  for (const { id } of HARNESSES.all) expect([id, await agentRunsAway(id)]).toEqual([id, true]);
});

test("an agent whose state cannot be given to another machine is refused there, and only there", async () => {
  await expect(refuseAgentAway(placed("w-1"), "no-such-harness")).rejects.toThrow(
    "keeps them where Corvi cannot give them",
  );
  await refuseAgentAway(placed(LOCAL_WORKER), "no-such-harness");
});
