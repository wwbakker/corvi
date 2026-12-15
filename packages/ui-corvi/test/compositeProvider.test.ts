import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeCorviClient, type CorviClient } from "@corvi/client";
import { compositeProvider } from "../src/config-files/compositeProvider.ts";
import { builtinOf, type ConfigPlace } from "../src/config-files/configFiles.ts";

/**
 * The Configuration view's tree over several places: a place reachable by path but not at the top
 * (a remote workspace's own server's built-ins, where a block's built-in template opens from) is
 * read on its own server, and a copy from it lands where it is pasted.
 */
type Sent = { readonly server: string; readonly url: URL; readonly body: unknown };

/** A client of one server that answers every read with `text`, and records what it was sent. */
const server = (name: string, text: string, sent: Sent[]): CorviClient =>
  makeCorviClient({
    baseUrl: `http://${name}.test`,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      sent.push({
        server: name,
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return url.pathname === "/api/files/read"
        ? Response.json({ _tag: "Text", text, revision: "r1", bytes: text.length })
        : Response.json({ file: "copied" });
    }) as typeof fetch,
  });

test("a built-in reachable by path is read on its own server, and listed nowhere at the top", async () => {
  const sent: Sent[] = [];
  const local = server("local", "label: Local feature\n", sent);
  const remote = server("remote", "label: Remote feature\n", sent);
  const builtin: ConfigPlace = {
    id: "Built-in",
    label: "Built-in",
    source: "builtin",
    client: local,
    root: { _tag: "builtin" },
  };
  const away: ConfigPlace = {
    id: "away",
    label: "Away",
    source: "workspace",
    workspace: "there",
    client: remote,
    root: { _tag: "workspace", workspace: "there" },
  };
  const places = [builtin, away];
  const provider = compositeProvider(places, {
    askRewrite: () => Effect.succeed("leave"),
    reachable: places.map(builtinOf),
  });

  const top = await Effect.runPromise(provider.list(""));
  expect(top.map((entry) => entry.path)).toEqual(["Built-in", "away"]);

  // The remote workspace's built-ins are its server's.
  const text = await Effect.runPromise(provider.read("away:builtin/feature.workflow.yaml"));
  expect(text).toBe("label: Remote feature\n");
  expect(sent.at(-1)?.server).toBe("remote");
  expect(sent.at(-1)?.url.searchParams.get("root")).toBe("builtin");

  // Copied into the workspace, it is read there and written there, with that server's text.
  sent.length = 0;
  await Effect.runPromise(provider.copy("away:builtin/feature.workflow.yaml", "away/feature.workflow.yaml"));
  expect(sent.every((one) => one.server === "remote")).toBe(true);
  const created = sent.find((one) => one.url.pathname === "/api/files/create");
  expect(created?.body).toMatchObject({
    root: { _tag: "workspace", workspace: "there" },
    file: "feature.workflow.yaml",
    content: "label: Remote feature\n",
  });
});
