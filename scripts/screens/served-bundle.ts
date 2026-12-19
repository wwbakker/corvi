/**
 * Whether an instance serves the page these sources make: what `bun run shot` asks before it
 * photographs one. A server serves the bundle it was given, so after an edit the pictures show the
 * old page until the bundle is built again, with nothing in them to say so.
 *
 * By content, not by time: the server does not say when its bundle was built, and a checkout or a
 * touched file moves a time without changing the page. A build in memory takes well under a second.
 */
import { bundlePage, type PageFile } from "@corvi/web/build";

/** How a stale bundle is put right, for the message that reports one. */
const REMEDY =
  "build the bundle again (a sandbox prints its `rebuild:` command) or restart the instance; " +
  "an instance of a checkout with other sources always differs";

/** Why the pictures of the instance at `url` would not show these sources, or undefined when it
 * serves what they make: the production build, or the development one `build:web --watch` serves. */
export const staleBundle = async (url: string): Promise<string | undefined> => {
  const serves = async (files: readonly PageFile[]): Promise<boolean> => {
    for (const { name, contents } of files) {
      const response = await fetch(`${url}/${name}`);
      if (!response.ok) throw new Error(`${url}/${name} answered ${response.status}`);
      if (!Buffer.from(await response.arrayBuffer()).equals(contents)) return false;
    }
    return true;
  };
  try {
    if (await serves(await bundlePage())) return undefined;
    if (await serves(await bundlePage({ development: true }))) return undefined;
  } catch (error) {
    return `could not tell whether ${url} serves the page these sources make: ${error instanceof Error ? error.message : String(error)}`;
  }
  return `${url} serves another page bundle than these sources make, so the pictures may show an older UI: ${REMEDY}`;
};
