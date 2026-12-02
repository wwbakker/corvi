import { expect, test } from "bun:test";

import { connectFailure } from "../../apps/server/src/capabilities/network.ts";

/**
 * The socket verdict behind an opaque transport failure. `fetch` throws the same
 * `TypeError: fetch failed` for every cause, so the classification is the whole point: it is what
 * lets the page say "nothing is serving there" rather than "unreachable".
 */

const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code });

const wrapped = (cause: unknown): TypeError => new TypeError("fetch failed", { cause });

test("a code on the thrown value itself is read", () => {
  expect(connectFailure(coded("connect ECONNREFUSED", "ECONNREFUSED"))).toBe("refused");
});

test("the code behind fetch's single cause is read", () => {
  expect(connectFailure(wrapped(coded("connect ECONNREFUSED 100.87.199.118:443", "ECONNREFUSED")))).toBe(
    "refused",
  );
  expect(connectFailure(wrapped(coded("getaddrinfo ENOTFOUND omarchy", "ENOTFOUND")))).toBe("notFound");
  expect(connectFailure(wrapped(coded("getaddrinfo EAI_AGAIN omarchy", "EAI_AGAIN")))).toBe("notFound");
});

test("an aggregate carrying its own code is read without walking its members", () => {
  const aggregate = Object.assign(new AggregateError([coded("refused", "ECONNREFUSED")]), {
    code: "ECONNREFUSED",
  });
  expect(connectFailure(wrapped(aggregate))).toBe("refused");
});

test("an aggregate whose members carry the code is read", () => {
  const aggregate = new AggregateError([
    coded("connect EHOSTUNREACH", "EHOSTUNREACH"),
    coded("connect ECONNREFUSED", "ECONNREFUSED"),
  ]);
  expect(connectFailure(wrapped(aggregate))).toBe("refused");
});

test("a failure it cannot name stays other rather than guessing", () => {
  expect(connectFailure(wrapped(coded("read ECONNRESET", "ECONNRESET")))).toBe("other");
  expect(connectFailure(wrapped(new Error("something else")))).toBe("other");
  expect(connectFailure(new DOMException("aborted", "AbortError"))).toBe("other");
  expect(connectFailure("fetch failed")).toBe("other");
  expect(connectFailure(undefined)).toBe("other");
});

test("a cause chain deeper than the bound terminates as other", () => {
  let error: Error = coded("bottom", "ECONNREFUSED");
  for (let depth = 0; depth < 10; depth += 1) error = wrapped(error);
  expect(connectFailure(error)).toBe("other");
});
