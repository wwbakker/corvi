/** The fonts the window draws with, on Linux: Blood asks Fontconfig for "sans-serif" and "monospace". */
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** What a program says, or nothing when it is not there or fails. */
export type Ask = (program: string, args: readonly string[]) => string;

const ask: Ask = (program, args) => {
  const { status, stdout } = spawnSync(program, args, { encoding: "utf8" });
  return status === 0 ? stdout.trim() : "";
};

/** The desktop's own interface font, as GTK and Chromium's `system-ui` use it; undefined where there is none.
 * The setting is a family, perhaps a style, and a size: `'Adwaita Sans Medium 11'`. */
export const interfaceFont = (say: Ask = ask): string | undefined => {
  const words = say("gsettings", ["get", "org.gnome.desktop.interface", "font-name"])
    .replaceAll("'", "")
    .replace(/[\s,]+[\d.]+$/, "")
    .split(" ");
  for (let count = words.length; count > 0; count--) {
    const family = words.slice(0, count).join(" ");
    if (family === "") return undefined;
    const found = say("fc-match", ["--format=%{family}", family]).split(",");
    if (found.some((name) => name.toLowerCase() === family.toLowerCase())) return family;
  }
  return undefined;
};

const escaped = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Fontconfig's file that puts `family` in front of the system's sans-serif font, over the settings in `base`. Those
 * may put another family in the place of "sans-serif", so what asked for it is marked before they are read. */
export const fontsWith = (family: string, base: string): string => `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <match target="pattern"><test name="family"><string>sans-serif</string></test><edit name="corviasks" mode="assign"><string>interface</string></edit></match>
  <include ignore_missing="yes">${escaped(base)}</include>
  <match target="pattern"><test name="corviasks"><string>interface</string></test><edit name="family" mode="prepend_first" binding="strong"><string>${escaped(family)}</string></edit></match>
</fontconfig>
`;

/** The environment in which the window finds the desktop's interface font; `directory` keeps the file that says so. */
export const withInterfaceFont = async (
  env: NodeJS.ProcessEnv,
  directory: string,
): Promise<NodeJS.ProcessEnv> => {
  const family = process.platform === "linux" ? interfaceFont() : undefined;
  if (family === undefined) return env;
  const file = join(directory, "interface-font.conf");
  await mkdir(directory, { recursive: true });
  await writeFile(file, fontsWith(family, env["FONTCONFIG_FILE"] ?? "/etc/fonts/fonts.conf"));
  return { ...env, FONTCONFIG_FILE: file };
};
