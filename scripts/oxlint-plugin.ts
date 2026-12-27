/** The lint rules oxlint does not have, which `oxlint.config.ts` loads as `corvi/<rule>`. */

/** What a rule is handed, as far as the rules here use it. */
interface RuleContext {
  readonly report: (finding: { readonly node: unknown; readonly message: string }) => void;
}

/** What a rule answers: a function per selector, called with each node the selector matches. */
type RuleVisitor = Readonly<Record<string, (node: unknown) => void>>;

/** A registration — a hook, `test`/`it`, or one reached through up to two modifiers, curried or not
 * (`test.skip`, `test.serial.skipIf(c)`, `test.skipIf(c).only`, `test.skipIf(c).each(rows)`). */
const REGISTRATIONS: readonly string[] = [
  "[callee.name=/^(test|it|beforeAll|afterAll|beforeEach|afterEach|onTestFinished)$/]",
  "[callee.object.name=/^(test|it)$/]",
  "[callee.object.object.name=/^(test|it)$/]",
  "[callee.callee.object.name=/^(test|it)$/]",
  "[callee.object.callee.object.name=/^(test|it)$/]",
  "[callee.callee.object.object.name=/^(test|it)$/]",
  "[callee.callee.object.callee.object.name=/^(test|it)$/]",
];

/** A registration given `budget(…)` as an argument or as an options object's `timeout`. */
const SCALED_TIMEOUT = REGISTRATIONS.flatMap((registration) => [
  `CallExpression${registration} > CallExpression.arguments[callee.name="budget"]`,
  `CallExpression${registration} > ObjectExpression.arguments > Property[key.name="timeout"] > CallExpression.value[callee.name="budget"]`,
]).join(", ");

/** The `bun:test` preload scales every test and hook timeout by `budget` (scripts/test-timeouts.ts):
 * one passed through `budget` as well would be scaled twice. */
const noScaledTestTimeout = {
  create: (context: RuleContext): RuleVisitor => ({
    [SCALED_TIMEOUT]: (node) =>
      context.report({
        node,
        message: "A test timeout is a plain literal: the bun:test preload already scales it by budget().",
      }),
  }),
};

/** An expression, as far as a matcher's chain is made of it: `expect(work()).resolves.not.toBe`. */
interface ChainNode {
  readonly type: string;
  readonly name?: string;
  readonly async?: boolean;
  readonly callee?: ChainNode;
  readonly object?: ChainNode;
  readonly property?: ChainNode;
  readonly arguments?: readonly ChainNode[];
}

/** Whether a node is `expect(…)` or `expect.soft(…)`. */
const isExpectCall = (node: ChainNode): boolean =>
  node.type === "CallExpression" &&
  (node.callee?.name === "expect" ||
    (node.callee?.object?.name === "expect" && node.callee.property?.name === "soft"));

/** Whether a call is a matcher that answers a promise: one through `.rejects` or `.resolves`, or a
 * `toThrow` of an async function, each with or without `.not`. */
const isAsyncMatcher = (call: ChainNode): boolean => {
  const names: string[] = [];
  let node = call.callee;
  while (node?.type === "MemberExpression") {
    names.push(node.property?.name ?? "");
    node = node.object;
  }
  if (node === undefined || !isExpectCall(node)) return false;
  return (
    names.includes("rejects") ||
    names.includes("resolves") ||
    (names[0]?.startsWith("toThrow") === true && node.arguments?.[0]?.async === true)
  );
};

/** An async `expect` answers a promise: without `await`, the test goes on, and may end, before the
 * check has run. */
const awaitAsyncExpect = {
  create: (context: RuleContext): RuleVisitor => ({
    "ExpressionStatement > CallExpression.expression": (node) => {
      if (isAsyncMatcher(node as ChainNode))
        context.report({
          node,
          message: "An async expect is a promise: await it, or the test ends without it.",
        });
    },
  }),
};

export default {
  meta: { name: "corvi" },
  rules: { "no-scaled-test-timeout": noScaledTestTimeout, "await-async-expect": awaitAsyncExpect },
};
