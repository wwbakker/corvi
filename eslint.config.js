import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * ESLint's recommended rules, explicit function types, unused-symbol hygiene, and pure-module
 * boundaries.
 *
 * The workspace dependency graph in docs/guides/architecture.md is enforced by `bun run boundaries`
 * (scripts/architecture.ts), and the web bundle test keeps Node out of the browser build.
 */

const pureBoundary = (extra = []) => [
  "error",
  {
    paths: [
      {
        name: "effect",
        message:
          "domain/** and model.ts are pure: no Effect runtime. A Schema goes in a file beside the model (e.g. questions/file.ts), which the model imports types from.",
      },
      { name: "bun", message: "domain/** and model.ts are pure: no Bun.*" },
    ],
    patterns: [
      {
        group: ["node:*", "bun:*", "effect/*", ...extra],
        message:
          "domain/** and a module's model.ts are pure: no node:*, no Bun.*, no Effect runtime. A Schema goes in a file beside the model (e.g. questions/file.ts).",
      },
    ],
  },
];

export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "assets/**",
      "shots/**",
      "apps/web/dist/**",
      "apps/android/out/**",
      "apps/server/whisper-stream/target/**",
    ],
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.eslintRecommended],
    // The TypeScript-aware rule below does this job; the base rule misreads types and overloads.
    rules: {
      "no-unused-vars": "off",
      // Terminal and shell code strips control characters on purpose; a regex naming them is
      // the point, not a typo.
      "no-control-regex": "off",
      // A `let` assigned once but read earlier by a closure (a timer its own callback clears) is
      // not a const in waiting.
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
    },
  },
  {
    files: [
      "apps/server/src/**/*.{ts,tsx}",
      "apps/server/test/**/*.{ts,tsx}",
      "apps/web/**/*.{ts,tsx}",
      "apps/android/**/*.{ts,tsx}",
      "apps/desktop/**/*.{ts,tsx}",
      "apps/cli-and-mcp/**/*.{ts,tsx}",
      "integrations/**/*.{ts,tsx}",
      "scripts/**/*.ts",
      "tests/**/*.{ts,tsx}",
      "packages/**/*.{ts,tsx}",
    ],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/explicit-function-return-type": [
        "error",
        {
          allowExpressions: true,
          allowTypedFunctionExpressions: true,
          allowConciseArrowFunctionExpressionsStartingWithVoid: true,
        },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  {
    files: ["packages/ui-corvi/src/domain/**/*.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser },
    rules: {
      "no-restricted-imports": pureBoundary(["**/effect/errors.ts"]),
      "no-restricted-globals": [
        "error",
        { name: "Bun", message: "domain/** is pure: no Bun.*" },
        { name: "process", message: "domain/** is pure: no ambient process" },
      ],
    },
  },
  {
    files: ["apps/server/src/**/model.ts", "packages/ui-corvi/src/**/model.ts"],
    languageOptions: { parser: tseslint.parser },
    rules: {
      "no-restricted-imports": pureBoundary(),
      "no-restricted-globals": [
        "error",
        { name: "Bun", message: "model.ts is pure: no Bun.*" },
        { name: "process", message: "model.ts is pure: no ambient process" },
      ],
    },
  },
  {
    // The `bun:test` preload scales every test and hook timeout by `budget` (scripts/test-timeouts.ts):
    // one passed through `budget` here as well would be scaled twice.
    files: ["**/test/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}", "**/*.test.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser },
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          // A registration — a hook, `test`/`it`, or one reached through up to two modifiers,
          // curried or not (`test.skip`, `test.serial.skipIf(c)`, `test.skipIf(c).only`, `test.skipIf(c).each(rows)`) —
          // given `budget(…)` as an argument or as an options object's `timeout`.
          selector: [
            "[callee.name=/^(test|it|beforeAll|afterAll|beforeEach|afterEach|onTestFinished)$/]",
            "[callee.object.name=/^(test|it)$/]",
            "[callee.object.object.name=/^(test|it)$/]",
            "[callee.callee.object.name=/^(test|it)$/]",
            "[callee.object.callee.object.name=/^(test|it)$/]",
            "[callee.callee.object.object.name=/^(test|it)$/]",
            "[callee.callee.object.callee.object.name=/^(test|it)$/]",
          ]
            .flatMap((registration) => [
              `CallExpression${registration} > CallExpression.arguments[callee.name="budget"]`,
              `CallExpression${registration} > ObjectExpression.arguments > Property[key.name="timeout"] > CallExpression.value[callee.name="budget"]`,
            ])
            .join(", "),
          message: "A test timeout is a plain literal: the bun:test preload already scales it by budget().",
        },
      ],
    },
  },
);
