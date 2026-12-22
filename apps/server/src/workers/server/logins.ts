/** A login that a program renews on two machines: each side of it, and which one is copied. */
import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Effect } from "effect";

import type { AskedProgram, AskedState } from "@corvi/agents/harnesses";
import { writeFileAtomic } from "@corvi/agents/node";
import type { RpcPeer } from "@corvi/workers/node/remote";

export const digest = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

const bytesOf = (path: string): Promise<Buffer | undefined> => readFile(path).catch(() => undefined);

/** One side of a login both machines may write. */
export type LoginSide = {
  readonly read: () => Promise<Buffer | undefined>;
  readonly write: (login: Buffer) => Promise<void>;
};

/** A login both machines may write: the one written since it was last the same on both is copied
 * to the other, this machine's when both were. Answers what is now on both. */
export const followOne = async (
  here: LoginSide,
  there: LoginSide,
  last: string | undefined,
): Promise<string | undefined> => {
  const ours = await here.read();
  const theirs = await there.read();
  if (ours !== undefined && digest(ours) !== last) {
    if (theirs === undefined || digest(theirs) !== digest(ours)) await there.write(ours);
    return digest(ours);
  }
  if (theirs !== undefined && digest(theirs) !== last) {
    await here.write(theirs);
    return digest(theirs);
  }
  return last;
};

export const loginFileHere = (path: string): LoginSide => ({
  read: () => bytesOf(path),
  write: async (login) => {
    const mode = await stat(path).then(
      (found) => found.mode & 0o777,
      () => 0o600,
    );
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await Effect.runPromise(writeFileAtomic(path, login.toString("utf8"), { mode }));
  },
});

export const loginFileThere = (peer: RpcPeer, path: string): LoginSide => ({
  read: async () => {
    const found = (await peer.call("fs.read", { path }).catch(() => undefined)) as
      { content: string } | undefined;
    return found === undefined ? undefined : Buffer.from(found.content, "base64");
  },
  write: async (login) => {
    await peer.call("fs.write", { path, content: login.toString("base64"), mode: 0o600 });
  },
});

export const askedLogin = (asked: AskedState, program: AskedProgram): LoginSide => ({
  read: async () => {
    const login = await Effect.runPromise(asked.readLogin(program));
    return login === undefined ? undefined : Buffer.from(login, "utf8");
  },
  write: (login) => Effect.runPromise(asked.writeLogin(program, login.toString("utf8"))),
});
