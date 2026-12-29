import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

import { kindsOf, memberOf, shapes, type Shape } from "@corvi/test-support/shapes";

/**
 * What the window and the phone send, held to `apps/api/shapes.json`. They read what the server writes in the same Blood
 * types, so that needs no test here. A request is another matter: the server takes most of them apart by hand, to say
 * what is wrong with one, and a field with another name than the server's would only be found by using it.
 */

type Field = {
  readonly name: string;
  readonly type: string;
  /** Whether it is left out when it is empty. */
  readonly isLeftOut: boolean;
};

const API = new URL("../../api/", import.meta.url);
const TYPE = String.raw`[\w.]+(?:<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>)?`;

/** The text up to the brace that closes it: a default can have braces of its own. */
const upToItsEnd = (text: string): string => {
  let depth = 1;
  const end = [...text].findIndex((it) => (depth += it === "{" ? 1 : it === "}" ? -1 : 0) === 0);
  return text.slice(0, end);
};

const structs = new Map<string, readonly Field[]>();
const enums = new Set<string>();
for (const folder of ["src/", "phone/src/"])
  for (const name of readdirSync(new URL(folder, API)).filter((it) => /(?<!_tests)\.blood$/.test(it))) {
    const source = readFileSync(new URL(folder + name, API), "utf8").replace(/^\s*\/\/.*$/gm, "");
    for (const [, one] of source.matchAll(/pub enum (\w+)/g)) enums.add(one!);
    for (const { 0: head, 1: struct, index } of source.matchAll(/pub struct (\w+) \{/g)) {
      const body = upToItsEnd(source.slice(index + head.length));
      const fields = body.matchAll(
        new RegExp(String.raw`(?:@std\.Json\(([^)]*)\)\s*)?\b(\w+): (${TYPE})`, "g"),
      );
      structs.set(
        struct!,
        [...fields].map(([, how = "", own, type]) => ({
          name: /rename: "([^"]+)"/.exec(how)?.[1] ?? own!,
          type: type!,
          isLeftOut: how.includes("omit_empty"),
        })),
      );
    }
  }

const SIMPLE: Readonly<Record<string, string>> = {
  str: "string",
  bool: "boolean",
  u64: "number",
  i64: "number",
  f64: "number",
};

const plainOf = (kind: Shape): string => {
  if (typeof kind === "string") return kind;
  if (Array.isArray(kind)) return "list";
  return "=" in kind ? typeof (kind["="] as readonly unknown[])[0] : "object";
};

/** What is wrong with a Blood type, when it is sent as this shape. */
const wrongs = (type: string, shape: Shape, at: string): readonly string[] => {
  const [, outer, inner] = /^(\w+)<(.*)>$/.exec(type) ?? [];
  if (outer === "Option") return wrongs(inner!, shape, at);
  const kinds = kindsOf(shape).filter((kind) => kind !== "null");
  // An enumeration has only the words that the server takes: it reads them as the same type.
  if (kinds.includes("unknown") || type === "std.json.Value" || enums.has(type)) return [];
  if (outer === "Vec") {
    const list = kinds.find((kind) => Array.isArray(kind)) as readonly [Shape] | undefined;
    return list === undefined ? [`${at} is no list`] : wrongs(inner!, list[0], `${at}[]`);
  }
  const objects = kinds.filter((kind) => plainOf(kind) === "object");
  if (outer === "Map") {
    const values = objects.flatMap((it) => memberOf(it, "*") ?? []);
    if (values.length === 0) return [`${at} is no map`];
    return values.flatMap((it) => wrongs(inner!.slice(inner!.indexOf(",") + 1).trim(), it.shape, `${at}{}`));
  }
  const simple = SIMPLE[type];
  if (simple !== undefined)
    return kinds.some((kind) => plainOf(kind) === simple) ? [] : [`${at} is no ${type}`];
  const fields = structs.get(type);
  if (fields === undefined) return [`${at}: ${type} is no type of the API`];
  if (objects.length === 0) return [`${at} is no object`];
  const found = fields.flatMap((field) => {
    const theirs = objects.flatMap((it) => memberOf(it, field.name) ?? memberOf(it, "*") ?? []);
    if (theirs.length === 0) return [`${at}.${field.name} is in no shape`];
    return theirs.flatMap((it) => wrongs(field.type, it.shape, `${at}.${field.name}`));
  });
  // One of several shapes is sent by the code that knows which.
  if (objects.length > 1) return found;
  const missing = Object.keys(objects[0]!)
    .filter((key) => key !== "*" && !key.endsWith("?"))
    .filter((key) => fields.find((field) => field.name === key)?.isLeftOut !== false)
    .map((key) => `${at}.${key} has to be sent`);
  return [...found, ...missing];
};

/** Requests that no program in Blood sends: agents and scripts do, or a type that is not only the API's. */
const BY_OTHERS = [
  "EntryStart",
  "FileCopyBody",
  "SubagentCreateRequest",
  "SubagentTurnRequest",
  "TerminalStatus",
];

/** Sent as a type with another name, which is an answer too. */
const NAMED: Readonly<Record<string, string>> = { OrchestratorSettingsPatch: "OrchestratorValues" };

const typeOf = (request: string): string => NAMED[request] ?? request;
const requests = [...new Set(Object.values(shapes.requests))].filter((it) => it !== "unknown") as string[];

test("each request has a type of the same name, or is not sent from here", () => {
  expect(requests.filter((name) => !structs.has(typeOf(name))).toSorted()).toEqual(BY_OTHERS);
});

test("what is sent is what the server takes", () => {
  expect(
    requests.filter((name) => structs.has(typeOf(name))).flatMap((name) => wrongs(typeOf(name), name, name)),
  ).toEqual([]);
});

test("the news that makes a page of the window old is news that the server sends", () => {
  const source = readFileSync(new URL("../core/news.blood", import.meta.url), "utf8");
  const list = /const SERVER_TOPICS[^=]*=([\s\S]*?)\n\]/.exec(source)![1]!;
  const named = [...list.matchAll(/\("([a-z-]+)", /g)].map(([, name]) => name!);
  const { "=": news } = shapes.types["EventName"] as { readonly "=": readonly string[] };
  // `notify` is shown at once.
  expect(named.toSorted()).toEqual(news.filter((name) => name !== "notify").toSorted());
});
