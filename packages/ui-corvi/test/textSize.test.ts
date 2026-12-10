import { afterEach, beforeEach, expect, test } from "bun:test";
import { steppedSize } from "../src/app-root/textSize.ts";

const KEY = "corvi:size-test";
let cookie = "";

beforeEach(() => {
  cookie = "";
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      get cookie(): string {
        return cookie;
      },
      set cookie(value: string) {
        cookie = value;
      },
    },
  });
});

afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
});

test("a size moves along its steps, stops at the limits, and is stored", () => {
  const size = steppedSize(KEY, [80, 100, 125], 100);
  expect(size.read()).toBe(100);
  expect(size.can("reset")).toBe(false);
  size.change("larger");
  expect(size.read()).toBe(125);
  expect(cookie).toStartWith(`${KEY}=125;`);
  expect(size.can("larger")).toBe(false);
  size.change("larger");
  expect(size.read()).toBe(125);
  size.change("reset");
  size.change("smaller");
  expect(size.read()).toBe(80);
  expect(size.can("smaller")).toBe(false);
});

test("a stored size is used, and one that is no step is not", () => {
  cookie = `${KEY}=125`;
  expect(steppedSize(KEY, [80, 100, 125], 100).read()).toBe(125);
  for (const bad of ["126", "", "large", "-1"]) {
    cookie = `${KEY}=${bad}`;
    expect(steppedSize(KEY, [80, 100, 125], 100).read()).toBe(100);
  }
});

test("a step starts from what this page shows, not from what another tab stored since", () => {
  const size = steppedSize(KEY, [80, 90, 100, 110, 125], 100);
  expect(size.read()).toBe(100);
  cookie = `${KEY}=125`;
  size.change("smaller");
  expect(size.read()).toBe(90);
});

test("a listener hears each change until it leaves, and nothing at a limit", () => {
  const size = steppedSize(KEY, [100, 125], 100);
  let heard = 0;
  const leave = size.subscribe(() => heard++);
  size.change("larger");
  size.change("larger");
  expect(heard).toBe(1);
  leave();
  size.change("reset");
  expect(heard).toBe(1);
});
