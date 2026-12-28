/**
 * What the API's JSON looks like, for tests of whoever answers or reads it: `apps/api/shapes.json`.
 *
 * The file has the shape of each answer and each request by address, and the named `types` they are made of. A shape is
 *
 * - `"string"`, `"number"`, `"boolean"`, `"null"`, `"unknown"` for anything, or the name of a type;
 * - `[shape]` for a list, and `{ "key": shape, "other?": shape }` for an object, whose `?` keys can be missing;
 * - `{ "*": shape }` for an object with keys of any name, beside those it says;
 * - `{ "=": ["a", "b"] }` for one of these values, and `{ "|": [shape, shape] }` for one of these shapes.
 */
import { readFileSync } from "node:fs";

export type Shape = string | readonly [Shape] | { readonly [key: string]: Shape | readonly unknown[] };

type Shapes = {
  readonly answers: Readonly<Record<string, Shape>>;
  readonly requests: Readonly<Record<string, Shape>>;
  readonly types: Readonly<Record<string, Shape>>;
};

export const shapes = JSON.parse(
  readFileSync(new URL("../../../../apps/api/shapes.json", import.meta.url), "utf8"),
) as Shapes;

const PLAIN = new Set(["string", "number", "boolean", "null", "unknown"]);

/** What can be there: a shape that is a name or one of several, as the shapes that it stands for. */
export const kindsOf = (shape: Shape): readonly Shape[] => {
  if (typeof shape === "string") {
    if (PLAIN.has(shape)) return [shape];
    const named = shapes.types[shape];
    if (named === undefined) throw new Error(`apps/api/shapes.json has no type ${shape}`);
    return kindsOf(named);
  }
  if (!Array.isArray(shape) && "|" in shape) return (shape["|"] as readonly Shape[]).flatMap(kindsOf);
  return [shape];
};

/** The shape at a key of an object, and whether the key can be missing. */
export const memberOf = (
  shape: Shape,
  key: string,
): { readonly shape: Shape; readonly canMiss: boolean } | undefined => {
  if (typeof shape === "string" || Array.isArray(shape)) return undefined;
  const members = shape as Readonly<Record<string, Shape>>;
  if (Object.hasOwn(members, key)) return { shape: members[key]!, canMiss: false };
  if (Object.hasOwn(members, `${key}?`)) return { shape: members[`${key}?`]!, canMiss: true };
  return undefined;
};

const fitsOne = (value: unknown, shape: Shape, at: string): readonly string[] => {
  if (shape === "unknown") return [];
  if (typeof shape === "string")
    return (shape === "null" ? value === null : typeof value === shape) ? [] : [`${at} is no ${shape}`];
  if (Array.isArray(shape))
    return Array.isArray(value)
      ? value.flatMap((one) => misfits(one, shape[0] as Shape, `${at}[]`))
      : [`${at} is no list`];
  if ("=" in shape)
    return (shape["="] as readonly unknown[]).includes(value) ? [] : [`${at} is ${JSON.stringify(value)}`];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${at} is no object`];
  const missing = Object.keys(shape)
    .filter((key) => key !== "*" && !key.endsWith("?") && !Object.hasOwn(value, key))
    .map((key) => `${at}.${key} is missing`);
  const wrong = Object.entries(value).flatMap(([key, one]) => {
    const member = memberOf(shape, key)?.shape ?? (shape as Readonly<Record<string, Shape>>)["*"];
    return member === undefined ? [`${at}.${key} is not in the shape`] : misfits(one, member, `${at}.${key}`);
  });
  return [...missing, ...wrong];
};

/** Why a value does not have a shape; nothing when it has. Of several shapes, for the one it is nearest to. */
export const misfits = (value: unknown, shape: Shape, at = ""): readonly string[] =>
  kindsOf(shape)
    .map((kind) => fitsOne(value, kind, at))
    .reduce((best, next) => (next.length < best.length ? next : best));

type Pattern = {
  readonly method: string;
  readonly shape: Shape;
  readonly literal: number;
  readonly pattern: RegExp;
};

const patternsOf = (all: Readonly<Record<string, Shape>>): readonly Pattern[] =>
  Object.entries(all)
    .map(([address, shape]) => {
      const [method = "", path = ""] = address.split(" ");
      const parts = path.split("/");
      const pattern = parts.map((part) => (part === "*" ? ".*" : part.startsWith(":") ? "[^/]+" : part));
      const literal = parts.filter((part) => part !== "*" && !part.startsWith(":")).length;
      return { method, shape, literal, pattern: new RegExp(`^${pattern.join("/")}$`) };
    })
    // The most literal address takes a request, as the server decides it.
    .sort((a, b) => b.literal - a.literal);
const ANSWERS = patternsOf(shapes.answers);
const REQUESTS = patternsOf(shapes.requests);

/** The shape at an address, such as `GET` and `/api/changes/C-1`. */
export const shapeAt = (of: "answers" | "requests", method: string, path: string): Shape | undefined =>
  (of === "answers" ? ANSWERS : REQUESTS).find((it) => it.method === method && it.pattern.test(path))?.shape;
