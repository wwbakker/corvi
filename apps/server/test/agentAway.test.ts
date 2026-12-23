import { expect, test } from "bun:test";

import { HARNESSES } from "../src/harnesses/registry.ts";
import { LOCAL_WORKER, WorkerId } from "@corvi/contracts/runners";
import { agentRunsAway, refuseAgentAway } from "../src/terminals/server/windows.ts";

test("every agent Corvi offers runs on a worker of another machine", async () => {
  for (const { id } of HARNESSES.all) expect([id, await agentRunsAway(id)]).toEqual([id, true]);
});

test("an agent whose state cannot be given to another machine is refused there, and only there", async () => {
  await expect(refuseAgentAway(WorkerId.make("w-1"), "no-such-harness")).rejects.toThrow(
    "keeps them where Corvi cannot give them",
  );
  await refuseAgentAway(LOCAL_WORKER, "no-such-harness");
});
