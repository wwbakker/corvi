/**
 * What a running terminal host is, and how it differs from the one this server would have started.
 *
 * Checkout and build are provenance; `protocol` is the compatibility contract. A host whose
 * protocol matches serves this server whatever it was started from, so a difference here is
 * something to report for the user to act on, never a reason to replace the host by itself.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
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

/** The host's own package, in Blood: `../../AGENTS.md` says what is in it. */
export const HOST_PACKAGE = fileURLToPath(new URL("../../host/", import.meta.url));

/** The files the host is made of, in a stable order: all of its package but the tests. */
export const hostSources = (hostPackage: string = HOST_PACKAGE): readonly string[] => [
  ...["package.blood", "package.lock"].map((name) => join(hostPackage, name)),
  ...readdirSync(join(hostPackage, "src"))
    .filter((name) => !name.endsWith("_tests.blood"))
    .toSorted()
    .map((name) => join(hostPackage, "src", name)),
];

/**
 * The identity of the host code: a content hash of what the host is made of, its compiler's version
 * (in `package.blood`) included.
 *
 * A hash rather than a commit id: a docs-only update must not ask for a host restart the way a host
 * change does. Twelve hex characters, which is what a person can compare in a dialog. Paths are
 * hashed relative to the package, so two checkouts of the same code agree.
 */
export const hostBuildId = (hostPackage: string = HOST_PACKAGE): string => {
  const hash = createHash("sha256");
  for (const source of hostSources(hostPackage)) {
    const contents = readFileSync(source);
    hash.update(`${relative(hostPackage, source)}\0${contents.length}\0`).update(contents);
  }
  return hash.digest("hex").slice(0, 12);
};

/** The host's name as a program on this computer. */
export const HOST_PROGRAM = process.platform === "win32" ? "corvi-terminal-host.exe" : "corvi-terminal-host";

/** Where `bun run build:host` puts the host with this id, and where it is started from. */
export const hostProgram = (id: string = hostBuildId()): string =>
  fileURLToPath(new URL(`../../out/${id}/${HOST_PROGRAM}`, import.meta.url));
