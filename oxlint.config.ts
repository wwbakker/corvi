import { defineConfig } from "oxlint";

/** The recommended rules, explicit function types and no unused symbols. */
export default defineConfig({
  plugins: ["typescript"],
  jsPlugins: ["./scripts/oxlint-plugin.ts"],
  ignorePatterns: [
    "node_modules/**",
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
      files: ["apps/**/*.ts", "integrations/**/*.ts", "packages/**/*.ts", "scripts/**/*.ts", "tests/**/*.ts"],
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
      files: ["**/test/**/*.ts", "tests/**/*.ts"],
      rules: { "corvi/no-scaled-test-timeout": "error", "corvi/await-async-expect": "error" },
    },
  ],
});
