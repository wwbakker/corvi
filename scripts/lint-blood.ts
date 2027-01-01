/**
 * Lints all Blood code: the server, the window and the phone app, which are one workspace, and the terminal host.
 *
 *   bun run lint     # this, and then the linter of the TypeScript
 *
 * Every finding fails it. Which rules are off is in the `blood-lint.json` of each. It needs no Clang.
 */
import { fileURLToPath } from "node:url";

import { lintBlood, Refusal } from "@corvi/blood/node/blood";

for (const folder of ["apps", "packages/terminal-host/host"])
  await lintBlood(fileURLToPath(new URL(`../${folder}`, import.meta.url))).catch((failure: unknown) => {
    // The other one is linted too, so that one run says all there is.
    console.error(failure instanceof Refusal ? `${folder}: ${failure.message}` : failure);
    process.exitCode = 1;
  });
