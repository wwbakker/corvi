/**
 * The page's bundle, built ahead of time with esbuild.
 *
 * The browser application is the Corvi UI (`packages/ui-corvi`) with the terminal
 * (`packages/ui-terminal`) in its slot, composed by `apps/web/src/main.tsx`; this is the one place
 * that knows how it is put together: the entry and styles are bundled, the HTML's two local references are rewritten,
 * and the icons, manifest and fonts are copied beside them. The server only serves the result
 * (`apps/server/src/app-root/pages.ts`), so a production instance never runs a bundler and a
 * missing bundle is a build problem, not a page problem.
 *
 * `bun run build:web` runs this once, with React's production build; `--watch` rebuilds when a source
 * file changes, with its development build.
 */
import { build } from "esbuild";
import { existsSync, readFileSync, realpathSync, watch } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fontsDir, SYMBOLS_FONT_FILE } from "./fonts.ts";

/** The page's entry and stylesheet: `apps/web/src`. */
const sourceDir = fileURLToPath(new URL("..", import.meta.url));

/** The page's HTML, manifest and icons: `apps/web/src/page`. */
const pageDir = join(sourceDir, "page");

/** Where a build goes when no output directory is named: `apps/web/dist`. */
export const defaultOutDir = fileURLToPath(new URL("../../dist", import.meta.url));

/** One bundle, written through a temp file: a reader never sees a half-written file. */
async function bundle(entrypoint: string, outfile: string, development: boolean): Promise<void> {
  const result = await build({
    entryPoints: [entrypoint],
    outfile,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    logLevel: "silent",
    write: false,
    // Said, not left to esbuild, whose default is React's development build: slower, and its
    // StrictMode runs every effect, so every read a page makes on mount, twice.
    define: { "process.env.NODE_ENV": JSON.stringify(development ? "development" : "production") },
    // The stylesheet's fonts are files the server serves from the build (`/fonts/:file`), not
    // sources to bundle.
    external: ["/fonts/*"],
  });
  for (const file of result.outputFiles) {
    const temporary = `${file.path}.tmp-${process.pid}`;
    await writeFile(temporary, file.contents);
    await rename(temporary, file.path);
  }
}

/**
 * Build the page into `outDir` (default `apps/web/dist`). The HTML keeps its shape; only two
 * references change: the script is the bundle above, and the icons are the copied files the
 * server's `/icons` route serves. `development` bundles React's development build, with its
 * warnings and StrictMode's checks: what `--watch` serves.
 */
export async function buildWeb(
  options: { readonly outDir?: string; readonly development?: boolean } = {},
): Promise<string> {
  const development = options.development ?? false;
  const outDir = resolve(options.outDir ?? defaultOutDir);
  await mkdir(outDir, { recursive: true });
  await bundle(join(sourceDir, "main.tsx"), join(outDir, "app.js"), development);
  await bundle(join(sourceDir, "styles.css"), join(outDir, "styles.css"), development);
  const html = (await readFile(join(pageDir, "index.html"), "utf8"))
    .replace("./main.tsx", "./app.js")
    .replaceAll("./icons/", "/icons/");
  await writeFile(join(outDir, "index.html"), html);
  await cp(join(pageDir, "manifest.webmanifest"), join(outDir, "manifest.webmanifest"));
  await cp(join(pageDir, "icons"), join(outDir, "icons"), { recursive: true });
  await copyFonts(outDir);
  return outDir;
}

/** The fonts `bun install` fetched (`fonts.ts`). Without them the build still succeeds: the page's
 * `@font-face` request then fails and the browser uses the rest of the stack, so only the icons
 * are missing. Stale fonts from an earlier build are removed, so `dist` says what this build has. */
async function copyFonts(outDir: string): Promise<void> {
  const target = join(outDir, "fonts");
  await rm(target, { recursive: true, force: true });
  if (!existsSync(join(fontsDir, SYMBOLS_FONT_FILE))) {
    console.warn(
      "web: no symbols font in apps/web/fonts; terminal icons will show as boxes. Run `bun run fonts`.",
    );
    return;
  }
  await cp(fontsDir, target, { recursive: true });
}

/** The source directories of the UI packages the page composes (`@corvi/ui-*` in this
 * workspace's dependencies): they are bundled in, so a change there makes the bundle stale. */
export const bundledSourceDirs = (): readonly string[] => {
  const webDir = fileURLToPath(new URL("../..", import.meta.url));
  const manifest = JSON.parse(readFileSync(join(webDir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  return Object.keys(manifest.dependencies ?? {})
    .filter((name) => name.startsWith("@corvi/ui-"))
    .map((name) => join(realpathSync(join(webDir, "node_modules", name)), "src"));
};

/** Build once, then rebuild whenever a source file changes. */
async function watchWeb(outDir: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rebuild = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void buildWeb({ outDir, development: true }).then(
        () => console.log(`web: rebuilt ${outDir}`),
        (e: unknown) => console.error(`web: rebuild failed — ${e instanceof Error ? e.message : String(e)}`),
      );
    }, 100);
  };
  for (const dir of [sourceDir, ...bundledSourceDirs()]) {
    watch(dir, { recursive: true }, rebuild);
    console.log(`web: watching ${dir}`);
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const outDir = resolve(outIndex >= 0 ? (args[outIndex + 1] ?? defaultOutDir) : defaultOutDir);
  const watching = args.includes("--watch");
  await buildWeb({ outDir, development: watching });
  console.log(`web: built ${outDir}`);
  if (watching) await watchWeb(outDir);
}
