/**
 * Test timeouts that scale like wait deadlines.
 *
 * A test states its timeout as a literal: `test("…", async () => {…}, 45_000)`. Prettier keeps a
 * numeric literal hugged to the closing brace. An identifier or a call (`budget(45_000)`) makes it
 * re-indent the whole body, so call sites stay literal, and the scaling happens here instead:
 * every timeout passed to `test`/`it` (and their modifiers) or a hook goes through `budget`, the
 * same factor every wait deadline takes, so a wait keeps fitting inside its test whatever the
 * scale. The `bunfig.toml` preload (`scripts/test-timeouts.ts`) installs this over `bun:test`.
 */
import { budget } from "./wait.ts";

type AnyFunction = (...args: never[]) => unknown;

/** The `bun:test` exports whose timeouts this scales, by their shape: this package does not import
 * `bun:test` itself. The rest of `bun:test` passes through unchanged. */
export interface ScaledTestApi {
  readonly test: AnyFunction;
  readonly it: AnyFunction;
  readonly beforeAll: AnyFunction;
  readonly afterAll: AnyFunction;
  readonly beforeEach: AnyFunction;
  readonly afterEach: AnyFunction;
  readonly onTestFinished: AnyFunction;
}

/** A timeout argument scaled — a number, or an options object's `timeout` — or undefined when the
 * argument is not one. */
const scaledTimeout = (timeout: unknown): unknown =>
  typeof timeout === "number"
    ? budget(timeout)
    : typeof timeout === "object" &&
        timeout !== null &&
        "timeout" in timeout &&
        typeof timeout.timeout === "number"
      ? { ...timeout, timeout: budget(timeout.timeout) }
      : undefined;

/** The arguments with the timeout scaled. The timeout is the argument right after the body —
 * `test(name, body, timeout)`, `beforeAll(body, timeout)` — or Bun's other order, right before it:
 * `test(name, timeout, body)`. Arguments without a body (`skipIf(condition)`, `each(table)`) come
 * back as they are. */
const withScaledTimeout = (args: readonly unknown[]): unknown[] => {
  const bodyIndex = args.findIndex((arg) => typeof arg === "function");
  if (bodyIndex === -1) return [...args];
  const timeoutIndex = bodyIndex === 2 ? 1 : bodyIndex + 1;
  const scaled = scaledTimeout(args[timeoutIndex]);
  return scaled === undefined ? [...args] : args.map((arg, index) => (index === timeoutIndex ? scaled : arg));
};

/** Each scaled function, by what it scales, and back: a function is scaled once, however often it
 * is asked for, and a scaled one is never scaled again. */
const scaledFunctions = new WeakMap<object, unknown>();
const originals = new WeakMap<object, object>();

/** `test`, scaled: calling it scales the timeout, and every modifier it has — `skip`, `only`,
 * `serial`, and the curried `skipIf(…)`, `if(…)`, `each(…)` — is scaled the same way, so
 * `test.skipIf(slow)("…", body, 30_000)` scales too. */
const scaledTestFunction = <F extends object>(target: F): F => {
  if (originals.has(target)) return target;
  const known = scaledFunctions.get(target);
  if (known !== undefined) return known as F;
  const scaled = new Proxy(target, {
    apply: (fn, thisArg: unknown, args: unknown[]) => {
      // Bun's modifiers check their receiver: `test.skipIf(…)` must see `test`, not this proxy.
      const receiver = typeof thisArg === "function" ? (originals.get(thisArg) ?? thisArg) : thisArg;
      const result: unknown = Reflect.apply(
        fn as (...args: unknown[]) => unknown,
        receiver,
        withScaledTimeout(args),
      );
      return typeof result === "function" ? scaledTestFunction(result) : result;
    },
    get: (fn, property) => {
      const value: unknown = Reflect.get(fn, property);
      const descriptor = Object.getOwnPropertyDescriptor(fn, property);
      // A proxy must return a frozen property as it is.
      const frozen = descriptor !== undefined && !descriptor.configurable && !descriptor.writable;
      return typeof value === "function" && !frozen ? scaledTestFunction(value) : value;
    },
  });
  scaledFunctions.set(target, scaled);
  originals.set(scaled, target);
  return scaled;
};

const scaledHook = <H extends AnyFunction>(hook: H): H => {
  if (originals.has(hook)) return hook;
  const known = scaledFunctions.get(hook);
  if (known !== undefined) return known as H;
  const call = hook as unknown as (...args: unknown[]) => unknown;
  const scaled = ((...args: unknown[]) => call(...withScaledTimeout(args))) as unknown as H;
  scaledFunctions.set(hook, scaled);
  originals.set(scaled, hook);
  return scaled;
};

/** The given `bun:test` functions with every timeout passed to them scaled by `budget`. Scaling
 * an already scaled set returns it as it is. */
export const scaleTestTimeouts = <Api extends ScaledTestApi>(api: Api): Pick<Api, keyof ScaledTestApi> => ({
  test: scaledTestFunction(api.test),
  it: scaledTestFunction(api.it),
  beforeAll: scaledHook(api.beforeAll),
  afterAll: scaledHook(api.afterAll),
  beforeEach: scaledHook(api.beforeEach),
  afterEach: scaledHook(api.afterEach),
  onTestFinished: scaledHook(api.onTestFinished),
});
