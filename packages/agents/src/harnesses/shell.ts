/** Text as a harness's command line takes it: shared by the implementations. */
import { pastable } from "../harness.ts";

export { pastable };

/** A shell word, quoted for `/bin/sh -c`. */
export const shellWord = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** A first message as a harness takes it on its command line, where a newline and a tab are text
 * and no other control character belongs. */
export const firstMessageWord = (prompt: string): string => shellWord(pastable(prompt));
