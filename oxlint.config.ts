import { defineConfig } from "oxlint";

/**
 * The recommended rules, explicit function types, unused-symbol hygiene, and pure-module
 * boundaries.
 *
 * The workspace dependency graph in docs/guides/architecture.md is enforced by `bun run boundaries`
 * (scripts/architecture.ts), and the web bundle test keeps Node out of the browser build.
 */

const pureImports = (extra: readonly string[] = []): ["error", object] => [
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
        // `*` stays inside a path segment: `node:fs/promises` needs the second form.
        group: ["node:*", "node:*/**", "bun:*", "bun:*/**", "effect/**", ...extra],
        message:
          "domain/** and a module's model.ts are pure: no node:*, no Bun.*, no Effect runtime. A Schema goes in a file beside the model (e.g. questions/file.ts).",
      },
    ],
  },
];

export default defineConfig({
  plugins: ["typescript"],
  jsPlugins: ["./scripts/oxlint-plugin.ts"],
  ignorePatterns: [
    "node_modules/**",
    "assets/**",
    "shots/**",
    "apps/web/dist/**",
    "apps/android/out/**",
    "apps/server-blood/out/**",
    "apps/server-blood/speech/whisper/**",
  ],
  // Code that is wrong or useless. The rules below are the recommended ones oxlint files elsewhere.
  categories: { correctness: "error" },
  rules: {
    "no-case-declarations": "error",
    "no-empty": "error",
    "no-fallthrough": "error",
    "no-prototype-builtins": "error",
    "no-regex-spaces": "error",
    "no-unexpected-multiline": "error",
    "no-useless-assignment": "error",
    "no-var": "error",
    "prefer-rest-params": "error",
    "prefer-spread": "error",
    "preserve-caught-error": "error",
    // Terminal and shell code strips control characters on purpose; a regex naming them is
    // the point, not a typo.
    "no-control-regex": "off",
    // A `let` assigned once but read earlier by a closure (a timer its own callback clears) is
    // not a const in waiting.
    "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
    "no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
        ignoreRestSiblings: true,
      },
    ],
  },
  overrides: [
    {
      files: [
        "apps/**/*.{ts,tsx}",
        "integrations/**/*.{ts,tsx}",
        "scripts/**/*.ts",
        "tests/**/*.{ts,tsx}",
        "packages/**/*.{ts,tsx}",
      ],
      rules: {
        "typescript/explicit-module-boundary-types": "error",
        "typescript/explicit-function-return-type": [
          "error",
          {
            allowExpressions: true,
            allowTypedFunctionExpressions: true,
            allowConciseArrowFunctionExpressionsStartingWithVoid: true,
          },
        ],
      },
    },
    {
      files: ["packages/ui-corvi/src/domain/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-imports": pureImports(["**/effect/errors.ts"]),
        "no-restricted-globals": [
          "error",
          { name: "Bun", message: "domain/** is pure: no Bun.*" },
          { name: "process", message: "domain/** is pure: no ambient process" },
        ],
      },
    },
    {
      files: ["apps/server/src/**/model.ts", "packages/ui-corvi/src/**/model.ts"],
      rules: {
        "no-restricted-imports": pureImports(),
        "no-restricted-globals": [
          "error",
          { name: "Bun", message: "model.ts is pure: no Bun.*" },
          { name: "process", message: "model.ts is pure: no ambient process" },
        ],
      },
    },
    {
      files: ["**/test/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}", "**/*.test.{ts,tsx}"],
      rules: { "corvi/no-scaled-test-timeout": "error", "corvi/await-async-expect": "error" },
    },
  ],
});
