/**
 * Persists the page's active base background hex (`#rrggbb`) in the state directory so Electron
 * opens its BrowserWindow and splash screen in the user's chosen theme on cold launch.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "@corvi/configuration/node";

/** Dusk's `--bg` token: fallback when no theme has been persisted yet or the file is malformed. */
export const DEFAULT_BACKGROUND = "#07062a";

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export const validHexColor = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return HEX_COLOR.test(trimmed) ? trimmed : undefined;
};

const themeBgPath = (dir: string = stateDir()): string => join(dir, "theme-bg");

export const readThemeBackground = (dir: string = stateDir()): string => {
  try {
    return validHexColor(readFileSync(themeBgPath(dir), "utf8")) ?? DEFAULT_BACKGROUND;
  } catch {
    return DEFAULT_BACKGROUND;
  }
};

export const writeThemeBackground = (hex: unknown, dir: string = stateDir()): boolean => {
  const valid = validHexColor(hex);
  if (valid === undefined) return false;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(themeBgPath(dir), `${valid}\n`);
    return true;
  } catch {
    return false;
  }
};
