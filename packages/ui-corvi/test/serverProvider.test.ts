import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { makeCorviClient, type FileApi } from "@corvi/client";
import type { FileRootRef } from "@corvi/contracts/files";
import { serverProvider } from "../src/file-browser/serverProvider.ts";

/**
 * The file API as the browser package's `FileProvider`, over a real client whose `fetch` is
 * scripted: which request each operation sends, and what each refusal becomes in the browser's
 * words. The routes themselves are the server's (`apps/server/test/fileApi*.test.ts`).
 */
type Sent = { readonly method: string; readonly url: URL; readonly body: unknown };

/** A wire whose server answers `respond`, recording what it was sent. */
const scripted = (respond: (sent: Sent) => Response): { api: FileApi; sent: Sent[] } => {
  const sent: Sent[] = [];
  const client = makeCorviClient({
    baseUrl: "http://corvi.test",
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const request = {
        method: init?.method ?? "GET",
        url: new URL(String(input)),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      sent.push(request);
      return respond(request);
    }) as typeof fetch,
  });
  return { api: client.files.within("client"), sent };
};

const root: FileRootRef = { _tag: "checkout", change: "demo", repo: "/repos/api" };
const refusal = (status: number, error: string): Response => Response.json({ error }, { status });
const failure = <A, E>(effect: Effect.Effect<A, E>): Promise<E> => Effect.runPromise(Effect.flip(effect));

describe("the file API as a provider", () => {
  test("a listing nobody waits for any more is called off", async () => {
    const reached = Deferred.makeUnsafe<AbortSignal | undefined>();
    const client = makeCorviClient({
      baseUrl: "http://corvi.test",
      // The server never answers: only the signal ends the request.
      fetch: ((_input: string | URL | Request, init?: RequestInit) => {
        Deferred.doneUnsafe(reached, Effect.succeed(init?.signal ?? undefined));
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }) as typeof fetch,
    });
    const provider = serverProvider(client.files.within("client"), root);
    const signal = await Effect.runPromise(
      Effect.gen(function* () {
        const listing = yield* Effect.forkChild(provider.list("src"));
        // Interrupted once its request is out, not before.
        const sent = yield* Deferred.await(reached);
        yield* Fiber.interrupt(listing);
        return sent;
      }),
    );
    expect(signal?.aborted).toBe(true);
  });

  test("a listing names its root, its folder and the context it runs as", async () => {
    const { api, sent } = scripted(() =>
      Response.json({ entries: [{ name: "a.ts", path: "src/a.ts", kind: "file" }] }),
    );
    const entries = await Effect.runPromise(serverProvider(api, root).list("src"));
    expect(entries).toEqual([{ name: "a.ts", path: "src/a.ts", kind: "file" }]);
    expect(sent[0]!.url.pathname).toBe("/api/files/list");
    expect(Object.fromEntries(sent[0]!.url.searchParams)).toEqual({
      root: "checkout",
      change: "demo",
      repo: "/repos/api",
      dir: "src",
      workspace: "client",
    });
  });

  test("a taken path is the browser's FileExistsError on create, move and copy", async () => {
    const { api } = scripted(() => refusal(409, "src/a.ts is there already"));
    const provider = serverProvider(api, root);
    for (const effect of [
      provider.create("src/a.ts", "file"),
      provider.move("src/b.ts", "src/a.ts"),
      provider.copy("src/b.ts", "src/a.ts"),
    ]) {
      const error = await failure(effect);
      expect(error._tag).toBe("FileExistsError");
      expect((error as { path: string }).path).toBe("src/a.ts");
    }
  });

  test("nothing there is FileNotFoundError, and any other refusal keeps the server's words", async () => {
    const missing = scripted(() => refusal(404, "src/gone.ts is not there"));
    expect((await failure(serverProvider(missing.api, root).list("src/gone.ts")))._tag).toBe(
      "FileNotFoundError",
    );

    const refused = scripted(() => refusal(400, "the shipped files are read-only: copy one to change it"));
    const error = await failure(serverProvider(refused.api, root).create("x", "directory"));
    expect(error._tag).toBe("FileOperationError");
    expect((error as { message: string }).message).toContain("the shipped files are read-only");

    // A 409 that is not about a taken path (a stale save) is the server's sentence too.
    const stale = scripted(() => refusal(409, "src/a.ts changed since it was read"));
    expect((await failure(serverProvider(stale.api, root).write("src/a.ts", "x")))._tag).toBe(
      "FileOperationError",
    );
  });

  test("a folder is made as a folder, and where it landed is heard", async () => {
    const { api, sent } = scripted(() => Response.json({ file: "logs", ignored: true }));
    const placed: unknown[] = [];
    await Effect.runPromise(
      serverProvider(api, root, { onPlaced: (where) => placed.push(where) }).create("logs", "directory"),
    );
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.url.pathname).toBe("/api/files/create");
    expect(sent[0]!.url.searchParams.get("workspace")).toBe("client");
    expect(sent[0]!.body).toEqual({ root, file: "logs", kind: "folder" });
    expect(placed).toEqual([{ file: "logs", ignored: true }]);
  });

  test("a text file is saved against the revision it was read at", async () => {
    const { api, sent } = scripted(({ url }) =>
      url.pathname.endsWith("/read")
        ? Response.json({ _tag: "Text", text: "a", revision: "r1", bytes: 1 })
        : Response.json({ revision: "r2" }),
    );
    const provider = serverProvider(api, root);
    expect(await Effect.runPromise(provider.read("a.ts"))).toBe("a");
    await Effect.runPromise(provider.write("a.ts", "b"));
    await Effect.runPromise(provider.write("a.ts", "c"));
    expect(sent.filter((s) => s.method === "PUT").map((s) => s.body)).toEqual([
      { root, file: "a.ts", text: "b", baseRevision: "r1" },
      { root, file: "a.ts", text: "c", baseRevision: "r2" },
    ]);
  });

  test("a delete names the revision of the question asked, or assesses first", async () => {
    const { api, sent } = scripted(({ method }) =>
      method === "DELETE"
        ? Response.json({})
        : Response.json({ file: "b", kind: "file", files: 1, lost: [], lostCount: 0, revision: "assessed" }),
    );
    const revisions = new Map([["a", "asked"]]);
    const provider = serverProvider(api, root, { revisions });
    await Effect.runPromise(provider.delete("a"));
    await Effect.runPromise(provider.delete("b"));
    expect(sent.map((s) => [s.method, s.url.pathname, s.url.searchParams.get("revision")])).toEqual([
      ["DELETE", "/api/files", "asked"],
      ["GET", "/api/files/deletion", null],
      ["DELETE", "/api/files", "assessed"],
    ]);
    // The question's revision is used once: a second delete of the same path asks again.
    expect(revisions.size).toBe(0);
  });
});
