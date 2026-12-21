import { expect, test } from "bun:test";
import { routeFetchOf } from "./helpers.ts";

type Req = Request & { readonly params: Record<string, string> };

const said = (what: string) => (req: Request) =>
  Response.json({ what, params: (req as Req).params, body: req.body === null ? null : "stream" });

const routeFetch = routeFetchOf({
  "/x/:id": { GET: said("param"), POST: said("param") },
  "/x/literal": { GET: said("literal") },
  "/nothing": { GET: () => undefined },
});

test("a path parameter arrives raw, as the listener hands it over", async () => {
  const response = await routeFetch("/x/a%20b");
  expect(await response.json()).toEqual({ what: "param", params: { id: "a%20b" }, body: null });
});

test("a literal route wins over a parameter route, whatever the table's order", async () => {
  expect((await (await routeFetch("/x/literal")).json()).what).toBe("literal");
});

test("a bodyless POST has an empty body, as the listener gives it", async () => {
  const response = await routeFetch("/x/1", { method: "POST" });
  expect((await response.json()).body).toBe("stream");
});

test("a method the path lacks is a 405 naming what it allows, and no route is a 404", async () => {
  const refused = await routeFetch("/x/literal", { method: "DELETE" });
  expect(refused.status).toBe(405);
  expect(refused.headers.get("allow")).toBe("GET");
  expect((await routeFetch("/elsewhere")).status).toBe(404);
  expect((await routeFetch("/nothing")).status).toBe(404);
});
