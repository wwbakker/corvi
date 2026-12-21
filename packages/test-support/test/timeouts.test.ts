import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { scaleTestTimeouts } from "@corvi/test-support/timeouts";

/** The preload is in effect: these registrations run under a scale of 4, so a 100ms timeout is at
 * least 400ms and a body that takes 200ms passes. Without the preload they time out. The scale is
 * restored before any test runs, and `budget` reads it when a test registers. */
const previousScale = process.env.CORVI_TEST_WAIT_SCALE;
process.env.CORVI_TEST_WAIT_SCALE = "4";
const slowerThanItsLiteral = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 200));
try {
  beforeAll(slowerThanItsLiteral, 100);
  test("a literal test timeout is scaled by the bun:test preload", slowerThanItsLiteral, 100);
  test.skipIf(false)("a skipIf test's literal timeout is scaled too", slowerThanItsLiteral, 100);
  test("an options object's timeout is scaled too", slowerThanItsLiteral, { timeout: 100 });
  test("a timeout before the body is scaled too", 100, slowerThanItsLiteral);
} finally {
  if (previousScale === undefined) delete process.env.CORVI_TEST_WAIT_SCALE;
  else process.env.CORVI_TEST_WAIT_SCALE = previousScale;
}

describe("scaleTestTimeouts", () => {
  const scale = process.env.CORVI_TEST_WAIT_SCALE;
  afterEach(() => {
    if (scale === undefined) delete process.env.CORVI_TEST_WAIT_SCALE;
    else process.env.CORVI_TEST_WAIT_SCALE = scale;
  });

  type Recorder = (...args: unknown[]) => void;
  interface RecordedTest extends Recorder {
    readonly skip: Recorder;
    readonly skipIf: (condition: boolean) => Recorder;
    readonly each: (table: readonly unknown[]) => Recorder;
  }
  interface RecordedApi {
    readonly test: RecordedTest;
    readonly it: RecordedTest;
    readonly beforeAll: Recorder;
    readonly afterAll: Recorder;
    readonly beforeEach: Recorder;
    readonly afterEach: Recorder;
    readonly onTestFinished: Recorder;
  }

  /** A stand-in `bun:test` that records what each function was called with. */
  const recording = (): { readonly api: RecordedApi; readonly calls: unknown[][] } => {
    const calls: unknown[][] = [];
    const recorder =
      (): Recorder =>
      (...args) => {
        calls.push(args);
      };
    const recordedTest = (): RecordedTest =>
      Object.assign(recorder(), { skip: recorder(), skipIf: () => recorder(), each: () => recorder() });
    const api: RecordedApi = {
      test: recordedTest(),
      it: recordedTest(),
      beforeAll: recorder(),
      afterAll: recorder(),
      beforeEach: recorder(),
      afterEach: recorder(),
      onTestFinished: recorder(),
    };
    return { api, calls };
  };

  const body = (): void => {};

  // The load factor is at least 1 and at most 4, so under a scale of 3 a scaled timeout is between
  // 3x and 12x.
  const expectScaled = (timeout: unknown, ms: number, scale = 3): void => {
    expect(timeout).toBeGreaterThanOrEqual(ms * scale);
    expect(timeout).toBeLessThanOrEqual(ms * 4 * scale);
  };

  test("scales a test's and a hook's timeout, as a number or an options object", () => {
    process.env.CORVI_TEST_WAIT_SCALE = "3";
    const { api, calls } = recording();
    const scaled = scaleTestTimeouts(api);
    scaled.test("a", body, 1_000);
    scaled.it("b", body, { timeout: 1_000, retry: 2 });
    scaled.beforeAll(body, 1_000);
    scaled.afterEach(body, 1_000);
    scaled.onTestFinished(body, 1_000);
    scaled.test("f", 1_000, body);
    expectScaled(calls[0]?.[2], 1_000);
    expectScaled((calls[1]?.[2] as { timeout: number }).timeout, 1_000);
    expect((calls[1]?.[2] as { retry: number }).retry).toBe(2);
    expectScaled(calls[2]?.[1], 1_000);
    expectScaled(calls[3]?.[1], 1_000);
    expectScaled(calls[4]?.[1], 1_000);
    expectScaled(calls[5]?.[1], 1_000);
    expect(calls[5]?.[2]).toBe(body);
  });

  test("without CORVI_TEST_WAIT_SCALE, only the machine's load scales a timeout", () => {
    delete process.env.CORVI_TEST_WAIT_SCALE;
    const { api, calls } = recording();
    scaleTestTimeouts(api).test("a", body, 1_000);
    expectScaled(calls[0]?.[2], 1_000, 1);
  });

  test("scaling a scaled set again scales nothing twice", () => {
    process.env.CORVI_TEST_WAIT_SCALE = "3";
    const { api, calls } = recording();
    const once = scaleTestTimeouts(api);
    const twice = scaleTestTimeouts(once);
    expect(twice.test).toBe(once.test);
    expect(twice.beforeAll).toBe(once.beforeAll);
    twice.test("a", body, 1_000);
    expectScaled(calls[0]?.[2], 1_000);
  });

  test("scales through modifiers, curried or not", () => {
    process.env.CORVI_TEST_WAIT_SCALE = "3";
    const { api, calls } = recording();
    const scaled = scaleTestTimeouts(api);
    scaled.test.skip("a", body, 1_000);
    scaled.test.skipIf(true)("b", body, 1_000);
    scaled.test.each([1])("c", body, 1_000);
    for (const call of calls) expectScaled(call[2], 1_000);
  });

  test("leaves calls without a timeout as they are", () => {
    const { api, calls } = recording();
    const scaled = scaleTestTimeouts(api);
    scaled.test("a", body);
    scaled.beforeEach(body);
    expect(calls).toEqual([["a", body], [body]]);
  });
});
