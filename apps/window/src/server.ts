/** A Corvi server for the window's tests. */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

export interface Sandbox {
  readonly url: string;
  readonly change: string;
  /** A shell of that change with nothing running in it. */
  readonly pane: string;
}

/** Use a server for tests, which shares nothing with a Corvi that is used, and has one change with a shell. */
export const withSandbox = async <T>(use: (sandbox: Sandbox) => Promise<T>): Promise<T> => {
  const child = spawn("bun", ["scripts/sandbox-server.ts", "--agents", "input", "--json"], {
    cwd: CHECKOUT,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise<void>((done) => child.once("close", () => done()));
  try {
    const lines = createInterface({ input: child.stdout });
    const line = await new Promise<string>((done, fail) => {
      lines.once("line", done);
      lines.once("close", () => fail(new Refusal("the sandbox server did not start")));
      child.once("error", fail);
    });
    const { url } = JSON.parse(line) as { readonly url: string };
    const all = (await (await fetch(`${url}/api/terminals`)).json()) as Record<
      string,
      readonly { readonly activePane: string }[]
    >;
    const [change, windows] = Object.entries(all)[0] ?? [];
    const pane = windows?.[0]?.activePane;
    if (change === undefined || pane === undefined) throw new Refusal("the sandbox server has no terminal");
    return await use({ url, change, pane });
  } finally {
    child.kill("SIGTERM");
    await ended;
  }
};
