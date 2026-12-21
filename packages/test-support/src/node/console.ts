/** What a test's code said on `console.error`, one string per call, in order. Disposing it puts
 * `console.error` back. */
export type CapturedErrors = Disposable & { readonly lines: readonly string[] };

/**
 * Take `console.error` for a test whose subject reports a failure, so the test asserts the line and a
 * passing run does not print it as if the run had a problem:
 *
 *     using errors = captureErrors();
 *     await somethingThatReports();
 *     expect(errors.lines).toEqual(["could not …"]);
 *
 * `using` restores it when the test's scope ends, also when the test fails. Work that outlives the call
 * under test may report later: wait for the line before the scope ends.
 */
export const captureErrors = (): CapturedErrors => {
  const original = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]): void => {
    lines.push(args.map(String).join(" "));
  };
  return {
    lines,
    [Symbol.dispose]: () => {
      console.error = original;
    },
  };
};
