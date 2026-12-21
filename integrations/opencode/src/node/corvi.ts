/** Running the Corvi CLI from inside opencode: its argv as given, no shell between. */
import { spawn } from "node:child_process";

import type { Exec } from "../relay-core.ts";

/** Run `corvi` with these arguments. A program that cannot be started answers code 127 with the
 * reason, so a caller handles one kind of failure. An abort ends the process: a long poll must not
 * outlive the opencode that asked. */
export const corviExec =
  (signal: AbortSignal): Exec =>
  (args) =>
    new Promise((resolve) => {
      const child = spawn("corvi", [...args], {
        stdio: ["ignore", "pipe", "pipe"],
        signal,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (text: string) => {
        stdout += text;
      });
      child.stderr.setEncoding("utf8").on("data", (text: string) => {
        stderr += text;
      });
      child.on("error", (error) => resolve({ code: 127, stdout, stderr: error.message }));
      child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    });
