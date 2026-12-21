import { expect, test } from "bun:test";
import { serverRequest } from "../src/capabilities/request.ts";

test("a method that may carry a body always has one, empty when nothing was sent", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
    const req = serverRequest("http://127.0.0.1:4000/api/x", { method });
    expect(req.method).toBe(method.toUpperCase());
    expect(req.body).not.toBeNull();
    expect(await req.text()).toBe("");
  }
});

test("a GET or HEAD has no body", () => {
  for (const method of ["GET", "HEAD"]) {
    expect(serverRequest("http://127.0.0.1:4000/api/x", { method }).body).toBeNull();
  }
});

test("a body that was sent arrives as it was, with the headers and signal given", async () => {
  const controller = new AbortController();
  const req = serverRequest("http://127.0.0.1:4000/api/x", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ startAgent: true }),
    signal: controller.signal,
  });
  expect(req.headers.get("sec-fetch-site")).toBe("same-origin");
  expect(await req.json()).toEqual({ startAgent: true });
  controller.abort();
  expect(req.signal.aborted).toBe(true);
});
