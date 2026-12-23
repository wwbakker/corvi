/**
 * What a running terminal host is, and how it differs from the one this server would have started.
 *
 * Checkout and build are provenance; `protocol` is the compatibility contract. A host whose
 * protocol matches serves this server whatever it was started from, so a difference here is
 * something to report for the user to act on, never a reason to replace the host by itself.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Owner } from "../protocol.ts";

/** The three facts that say which host this is. */
export type HostIdentity = {
  readonly checkout: string;
  readonly buildId: string;
  readonly protocol: number;
};

/** One way a running host is not the host this server would have started. `theirs` is the running
 * host's value and `ours` the one this server asked for. */
export type HostMismatch =
  | { readonly kind: "checkout"; readonly theirs: string; readonly ours: string }
  | { readonly kind: "build"; readonly theirs: string; readonly ours: string }
  | { readonly kind: "protocol"; readonly theirs: number; readonly ours: number };

export const identityOf = (owner: Owner): HostIdentity => ({
  checkout: owner.checkout,
  buildId: owner.buildId,
  protocol: owner.protocol,
});

/** The reasons `theirs` is not what `ours` describes, in a stable order. */
export const mismatches = (ours: HostIdentity, theirs: HostIdentity): readonly HostMismatch[] => {
  const found: HostMismatch[] = [];
  if (theirs.checkout !== ours.checkout) {
    found.push({ kind: "checkout", theirs: theirs.checkout, ours: ours.checkout });
  }
  if (theirs.buildId !== ours.buildId) {
    found.push({ kind: "build", theirs: theirs.buildId, ours: ours.buildId });
  }
  if (theirs.protocol !== ours.protocol) {
    found.push({ kind: "protocol", theirs: theirs.protocol, ours: ours.protocol });
  }
  return found;
};

/** The host process's entry point: what `ensureHost` runs, and where its identity starts. */
export const HOST_ENTRY = fileURLToPath(new URL("./host/main.ts", import.meta.url));

/** A static import or re-export: a statement that starts a line (so a comment line, which starts
 * with `*` or `//`, never is one), with no `=` or `(` before its `from` (so `Buffer.from(".")` in
 * an `export const` is not), spanning lines for a multi-line specifier list. Type-only forms are
 * included: they cost nothing to hash and cannot be told apart cheaply. */
const STATIC_SPECIFIER =
  /^[ \t]*(?:import|export)\b[^"'`;=()]*?(?<![\w$.])from\s*["']([^"']+)["']|^[ \t]*import\s*["']([^"']+)["']/gm;

/** A dynamic `import("…")`, anywhere but on a comment line.
 *
 * Both are a scan, not a parser: a commented-out block whose lines do not start with `*`, an
 * `import("…")` inside a string, or one after code on the same line still count. That only ever
 * adds a module (or, if it names no file, fails the scan, which reads as an unknown build): the
 * identity is a notice, never a reason to replace a host, so the scan is kept simple. */
const DYNAMIC_SPECIFIER = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

const onCommentLine = (text: string, at: number): boolean => {
  const line = text.slice(text.lastIndexOf("\n", at) + 1, at).trimStart();
  return line.startsWith("//") || line.startsWith("*") || line.startsWith("/*");
};

/** The module specifiers a source file imports, static and dynamic. */
const specifiersOf = (text: string): readonly string[] => [
  ...[...text.matchAll(STATIC_SPECIFIER)].map((match) => (match[1] ?? match[2])!),
  ...[...text.matchAll(DYNAMIC_SPECIFIER)]
    .filter((match) => !onCommentLine(text, match.index))
    .map((match) => match[1]!),
];

/** The repository modules the host process runs: `entry` and everything it imports, followed
 * through relative paths and workspace packages (`@corvi/...`), in a stable order. Node built-ins
 * and installed packages are not followed: they change with the lockfile, not with this code. */
export const hostModules = (entry: string = HOST_ENTRY): readonly string[] => {
  const seen = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) pending.push(resolve(dirname(file), specifier));
      else if (specifier.startsWith("@corvi/")) pending.push(fileURLToPath(import.meta.resolve(specifier)));
    }
  }
  return [...seen].sort();
};

/**
 * The identity of the host code: a content hash of the modules the host process runs.
 *
 * A hash rather than a commit id, because the host runs from source: what matters is exactly the
 * code that would start, and a docs-only update must not ask for a host restart the way a host
 * change does. The server's side of the socket (`host-client.ts`) is not imported by the host, so
 * a change there does not either. Twelve hex characters, which is what a person can compare in a
 * dialog. Paths are hashed relative to the entry's directory, so two checkouts of the same code
 * agree.
 */
export const hostBuildId = (entry: string = HOST_ENTRY): string => {
  const hash = createHash("sha256");
  const base = dirname(entry);
  for (const module of hostModules(entry)) {
    hash.update(relative(base, module));
    hash.update(readFileSync(module));
  }
  return hash.digest("hex").slice(0, 12);
};

/** The identity of a program that connects a machine: its own code, and the host's, which it starts by its
 * path and so does not import. The server it connects to is told the host's. */
export const programBuildId = (program: string): string => `${hostBuildId(program)}-${hostBuildId()}`;
