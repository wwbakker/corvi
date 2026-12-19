/**
 * Whether an instance serves the page these sources make: what `bun run shot` asks before it
 * photographs one. A server serves the bundle it was given, so after an edit the pictures show the
 * old page until the bundle is built again, with nothing in them to say so.
 * The page tests ask the same of the build they drive (`isCurrentPage`, `@corvi/web/build`).
 */
import { isCurrentPage } from "@corvi/web/build";

/** How a stale bundle is put right, for the message that reports one. */
const REMEDY =
  "build the bundle again (a sandbox prints its `rebuild:` command) or restart the instance; " +
  "an instance of a checkout with other sources always differs";

/** Why the pictures of the instance at `url` would not show these sources, or undefined when it
 * serves what they make. */
export const staleBundle = async (url: string): Promise<string | undefined> => {
  const read = async (name: string): Promise<Uint8Array> => {
    const response = await fetch(`${url}/${name}`);
    if (!response.ok) throw new Error(`${url}/${name} answered ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  };
  try {
    if (await isCurrentPage(read)) return undefined;
  } catch (error) {
    return `could not tell whether ${url} serves the page these sources make: ${error instanceof Error ? error.message : String(error)}`;
  }
  return `${url} serves another page bundle than these sources make, so the pictures may show an older UI: ${REMEDY}`;
};
