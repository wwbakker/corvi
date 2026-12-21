/** The browser tabs file's own shape (`<change>/browser-tabs.json`): the change's tabs as the wire
 * carries them, in the row's order, and the number the next tab's id takes, so an id is never
 * handed out twice. */
import { Schema } from "effect";

import { BrowserTabSchema } from "@corvi/contracts/browser";

export const BrowserTabsFileSchema = Schema.Struct({
  next: Schema.Number,
  tabs: Schema.Array(BrowserTabSchema),
});
export type BrowserTabsFile = typeof BrowserTabsFileSchema.Type;
