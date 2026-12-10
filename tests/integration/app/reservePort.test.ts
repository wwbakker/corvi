import { expect, test } from "bun:test";
import { createServer } from "node:net";

import { reservePort } from "../helpers.ts";

/** A reserved port must stay free until its test binds it, so it may not be one the OS hands to
 * whoever asks for port 0 next: a "down" remote was once the test's own server. */
test("reserved ports are distinct, bindable, and below the range the OS assigns from", async () => {
  const ports: number[] = [];
  for (let i = 0; i < 50; i++) ports.push(await reservePort());

  expect(new Set(ports).size).toBe(ports.length);
  expect(Math.min(...ports)).toBeGreaterThanOrEqual(20_000);
  expect(Math.max(...ports)).toBeLessThan(32_768);

  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(ports[0], "127.0.0.1", () => resolve());
  });
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
