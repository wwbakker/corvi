/**
 * The font with the icons that prompts and agents print in a terminal, which no font of a system has: the one of Nerd Fonts
 * with nothing but its icons, each as wide as a cell. It is downloaded once for all checkouts, and not in git: it is 2.6 MB.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const RELEASE = "v3.5.1";
const NAME = "SymbolsNerdFontMono-Regular.ttf";
const URL = `https://raw.githubusercontent.com/ryanoasis/nerd-fonts/${RELEASE}/patched-fonts/NerdFontsSymbolsOnly/${NAME}`;
const SHA256 = "fe471e538392f51910faab985fa8e192a39dd3426125edd15b71b3680df0e749";

/** The font in the folder `cache`. None when it cannot be had now: the window works without, with boxes for icons. */
export const iconFont = async (
  cache = join(process.env.HOME || process.env.USERPROFILE || homedir(), ".cache", "corvi", "nerd-fonts"),
  get: (url: string) => Promise<Response> = fetch,
): Promise<string | undefined> => {
  const folder = join(cache, RELEASE);
  const place = join(folder, NAME);
  if (existsSync(place)) return place;
  try {
    const response = await get(URL);
    if (!response.ok) throw new Error(`the answer was ${response.status}`);
    const contents = new Uint8Array(await response.arrayBuffer());
    const sha256 = createHash("sha256").update(contents).digest("hex");
    if (sha256 !== SHA256) throw new Error(`its SHA-256 is ${sha256}, not ${SHA256}`);
    await mkdir(folder, { recursive: true });
    const fresh = `${place}.${process.pid}`;
    await writeFile(fresh, contents);
    await rename(fresh, place);
    return place;
  } catch (failure) {
    const why = failure instanceof Error ? failure.message : String(failure);
    console.error(`Icons in terminals will be boxes until the next build: ${URL} could not be used: ${why}`);
    return undefined;
  }
};
