/** The phone operations: each names its route and decodes what the server answers. */
import { expect, test } from "bun:test";

import { makeCorviClient } from "../src/index.ts";

test("the phone operations name their routes and decode the answer", async () => {
  const calls: { url: string; method: string; body?: string }[] = [];
  const install = { serial: "A1B2", state: "building" };
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000/",
    fetch: async (input, init) => {
      const method = init?.method ?? "GET";
      calls.push({
        url: String(input),
        method,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return Response.json(
        method === "GET"
          ? { available: true, phones: [{ serial: "A1B2", name: "Pixel 9", allowed: true }], install: null }
          : install,
      );
    },
  });
  expect((await client.phones.list()).phones[0]?.name).toBe("Pixel 9");
  expect((await client.phones.install({ serial: "A1B2" })).state).toBe("building");
  expect(calls).toEqual([
    { url: "http://127.0.0.1:4000/api/android-app/phones", method: "GET" },
    {
      url: "http://127.0.0.1:4000/api/android-app/install",
      method: "POST",
      body: JSON.stringify({ serial: "A1B2" }),
    },
  ]);
});
