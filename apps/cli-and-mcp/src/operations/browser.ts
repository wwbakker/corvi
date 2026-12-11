/** A change's browser tabs: the web pages its user sees beside the terminal windows. An agent opens
 * one to put a page in front of the user (its dev server, the pull request); it lands at the end of
 * the change's row without taking the screen. It can read one back, a screenshot or its text, to
 * check what its dev server shows: through a Corvi app window that shows the change, and only for a
 * page on this machine's loopback or a private network address. */
import { Schema } from "effect";

import { browserTabLabel, type BrowserTabDto } from "@corvi/contracts/browser";

import { done, inChange } from "./shared.ts";
import { operation } from "./types.ts";

const line = (tab: BrowserTabDto): string => `${tab.id}\t${browserTabLabel(tab)}\t${tab.url}`;

export const browserList = operation({
  name: "browser.list",
  cliPath: ["browser", "list"],
  audience: { agent: "browser" },
  summary: "this change's browser tabs: id, name and address",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const { tabs } = await context.client.browser.list(inChange(context));
    return done(tabs, tabs.length === 0 ? "no browser tabs" : tabs.map(line).join("\n"));
  },
});

export const browserOpen = operation({
  name: "browser.open",
  cliPath: ["browser", "open"],
  audience: { agent: "browser" },
  summary: "open a web page as a tab of this change, for the user to see",
  scope: "change",
  parameters: Schema.Struct({
    url: Schema.NonEmptyString.annotate({
      description: "the page's address: http or https (localhost:3000 opens http://localhost:3000)",
    }),
  }),
  cli: { positionals: ["url"] },
  run: async (context, params) => {
    const { tab } = await context.client.browser.open(inChange(context), params.url);
    return done(tab, `opened ${tab.id}: ${tab.url}`);
  },
});

export const browserClose = operation({
  name: "browser.close",
  cliPath: ["browser", "close"],
  audience: { agent: "browser" },
  summary: "close one of this change's browser tabs",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the tab's id, as browser list prints it" }),
  }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const { tabs } = await context.client.browser.close(inChange(context), params.id);
    return done(tabs, `closed ${params.id}`);
  },
});

const tabId = Schema.NonEmptyString.annotate({ description: "the tab's id, as browser list prints it" });

export const browserScreenshot = operation({
  name: "browser.screenshot",
  cliPath: ["browser", "screenshot"],
  audience: { agent: "browser" },
  summary:
    "save a picture of a tab's page and print the PNG's path (the Corvi app must show this change; localhost pages only)",
  scope: "change",
  parameters: Schema.Struct({ id: tabId }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const result = await context.client.browser.read(inChange(context), params.id, "screenshot");
    return done(result, result.kind === "screenshot" ? result.path : "");
  },
});

export const browserText = operation({
  name: "browser.text",
  cliPath: ["browser", "text"],
  audience: { agent: "browser" },
  summary: "print a tab's page as text (the Corvi app must show this change; localhost pages only)",
  scope: "change",
  parameters: Schema.Struct({ id: tabId }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const result = await context.client.browser.read(inChange(context), params.id, "text");
    if (result.kind !== "text") return done(result, "");
    const more = result.truncated ? "\n[the page has more text than this]" : "";
    return done(result, `${result.url}\n${result.title}\n\n${result.text}${more}`);
  },
});

export const BROWSER_OPERATIONS = [
  browserList,
  browserOpen,
  browserClose,
  browserScreenshot,
  browserText,
] as const;
