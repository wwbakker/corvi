/**
 * Screenshots every surface the catalog names, on a running instance: the live walk,
 * `bun run shot`.
 *
 *   bun run shot                    # Chromium, against http://127.0.0.1:4000
 *   CORVI_HEADED=1 bun run shot     # with a window, when captures come out stale
 *   CORVI_URL=... bun run shot
 *   bun run shot feedback settings  # only the surfaces whose names contain a word
 *   bun run shot settings --click '.settings-tree .node:text-is("Ideation")'
 *
 * What this file is: the walk of a running Corvi, for when you are looking at a dev server and
 * want the pages as pictures. It reads the change the catalog's change entries are about from the
 * instance itself — the first change that is not an idea; when there is none, those entries are
 * skipped and named — and writes `shots/live/NN-<surface>.png` in catalog order, honouring each
 * entry's theme and viewport. A surface that does not arrive is reported and fails the command: a
 * person running this wants to know which page did not come up, not a folder that quietly holds
 * fewer pictures. A surface whose setup needs content a brand-new instance does not have — an
 * script or prompt file to edit, an uncommitted change to review — is skipped with a line naming it and the
 * reason, and the rest are still captured. The distinction is the walk's: a failed setup is fatal
 * in `bun run screens`, whose fixture promises that content.
 *
 * Words on the command line choose surfaces by part of their catalog name (`shot-args.ts`), and
 * `--click <selector>` clicks the one chosen surface into a state after its own setup — a tab, a
 * settings section — before it is captured. A chosen change surface on an instance with no started
 * change fails rather than being skipped (the other chosen surfaces are still captured), and a click that cannot be made fails with a
 * `-failed.png`: both were asked for by name. A filtered run still clears `shots/live`, and leaves
 * the catalog-coverage check to the full walk.
 *
 * Two shots cannot race on `shots/live`: the walk holds `shots/live.lock` (`scripts/screens/screen-lock.ts`).
 *
 * A server serves the bundle it was given, so after an edit its pages are the old ones until that
 * bundle is built again. The walk compares what the instance serves with what these sources make
 * (`served-bundle.ts`) and says so when they differ, first and again in the report; the pictures are
 * still taken, since an instance of another checkout is worth a picture too.
 *
 * What it is not: a comparison and not a fixture. It starts no server, gives it no build, stubs
 * nothing and compares nothing — the pictures are the instance's own data, including the answers
 * a machine without `az` or `gh` gives, because a `shot` of stub data would be a picture of
 * nothing. The comparison against an earlier revision is `bun run screens` (`scripts/screens/screens.ts`),
 * which shares this walk's capture (`scripts/screens/screen-capture.ts`) and skips this walk's `live`
 * entries (the terminal page and the Appearance section, which need a real shell or the settings
 * tree's own state).
 *
 * Against an isolated instance, never the installed app: a change page opens a terminal, and a
 * change's checkout is where the typed commands run. Chromium because that is what the app is —
 * the window is Electron, and Electron is Chromium (docs/manual/interface.md). A window that other
 * windows cover stops painting, and the capture then serves a stale frame; the launch flags keep it
 * compositing, and `CORVI_HEADED=1` opens it as a real window for the cases that still come out
 * stale. Read a shot against what you expect to see before trusting it.
 */
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { env } from "@corvi/configuration/node";
import { settleLayout } from "@corvi/test-support/browser";
import { captureSurface, takeActiveBrowser, type Finding } from "./screen-capture.ts";
import { SURFACES, changeRoute, fileNameOf, isChangeSurface, type Surface } from "./screen-catalog.ts";
import { clickThrough } from "./click-through.ts";
import { parseShotArgs, selectSurfaces, SHOT_USAGE } from "./shot-args.ts";
import { staleBundle } from "./served-bundle.ts";
import { releaseLock, takeLock } from "./screen-lock.ts";
import { cleanupOnce, installSignalCleanup } from "../run-lifecycle.ts";

/** The instance to walk, from `CORVI_URL`: the dev server the app starts by default. */
const url = (process.env[env("URL")] ?? "http://127.0.0.1:4000").replace(/\/+$/, "");

/** Where the images go, from the repository root. Cleared at the start of every run, so the list
 * this run prints is the whole of what is there. */
const OUT = join("shots", "live");

/** This walk's own lock, beside the images it guards. */
const LOCK = resolve("shots", "live.lock");

/** Set by a signal: the walk stops rather than starting another surface, and its cleanup removes
 * the output directory only once this run has cleared it. */
let interrupted = false;
let outputOwned = false;

const headed = process.env[env("HEADED")] !== undefined;

/** What the command line chose. A flag this walk does not take is refused rather than ignored (its
 * variables are `CORVI_URL` and `CORVI_HEADED`), and so is a word no surface name contains: a typo
 * must not become a quiet walk of something else. */
const parsed = parseShotArgs(process.argv.slice(2));
const chosen =
  "error" in parsed
    ? parsed
    : selectSurfaces(
        SURFACES.map((surface) => surface.name),
        parsed,
      );
if ("error" in parsed || "error" in chosen) {
  console.error(
    `shot: ${"error" in parsed ? parsed.error : "error" in chosen ? chosen.error : ""}\n${SHOT_USAGE}`,
  );
  process.exit(2);
}
const selectedNames = new Set(chosen.selected);
const filtered = parsed.words.length > 0;
const clicks = parsed.clicks;

/** The surface as this run captures it: with `--click`, its own setup and then the clicks, each
 * followed by a settle so the next selector is looked for in the page the click made. */
const withClicks = (surface: Surface): Surface =>
  clicks.length === 0
    ? surface
    : {
        ...surface,
        setup: async (page, context) => {
          await surface.setup?.(page, context);
          await clickThrough(page, clicks, async (clicked) => {
            await settleLayout(clicked).catch(() => undefined);
          });
        },
      };

/** The instant relative times are measured from: now, because this is a picture of the instance
 * as it is. It is frozen for the run, so `3h ago` does not move between two surfaces. */
const now = new Date();

/** One change on the instance, as the catalog needs it: which change the change pages are about,
 * and whether it has started. */
type ListedChange = {
  readonly id: string;
  readonly state?: string;
};

/** What the instance lists. A refusal here is the command's whole failure: without the change
 * list there is nothing to walk, and guessing an id would photograph the plan fallback. */
const listedChanges = async (): Promise<ListedChange[]> => {
  const response = await fetch(`${url}/api/changes`);
  if (!response.ok) {
    throw new Error(`${url}/api/changes answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as ListedChange[];
};

/** The walk itself, with the lock already held. */
const walk = async (): Promise<void> => {
  const changes = await listedChanges();
  // The first change that is not an idea: an idea has no dashboard, no review and no terminal
  // worth a picture, and this is the change the catalog's change entries are about.
  const change = changes.find((record) => record.state !== "Ideation");
  const changeId = change?.id;

  const chosenSurfaces = SURFACES.map((surface, index) => ({ surface, index })).filter(({ surface }) =>
    selectedNames.has(surface.name),
  );
  const walkable = chosenSurfaces.filter(
    ({ surface }) => changeId !== undefined || !isChangeSurface(surface),
  );
  const skipped = chosenSurfaces.filter(({ surface }) => changeId === undefined && isChangeSurface(surface));

  outputOwned = true;
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  console.log(`shot: chromium against ${url}`);
  const findings: Finding[] = [];
  const stale = await staleBundle(url);
  if (stale !== undefined) {
    console.warn(`shot: ${stale}`);
    findings.push({
      surface: "the instance",
      kind: "stale-bundle",
      detail: stale,
      fatal: false,
      pass: "after",
    });
  }
  if (changeId === undefined && filtered && skipped.length > 0) {
    // A change page asked for by name, on an instance with nothing to show it about, is a failure
    // rather than a skip; the other chosen surfaces are still captured.
    for (const { surface } of skipped) {
      findings.push({
        surface: surface.name,
        kind: "did-not-arrive",
        detail: `a change page, and ${url} has no change out of Ideation (bun run sandbox:server seeds one)`,
        fatal: true,
        pass: "after",
      });
    }
  } else if (changeId === undefined && skipped.length > 0) {
    const names = skipped.map(({ surface, index }) => fileNameOf(index, surface).replace(/\.png$/, ""));
    console.log(
      `shot: no change on this instance — ${names.join(", ")} ${skipped.length === 1 ? "was" : "were"} skipped`,
    );
  } else {
    console.log(`shot: change ${changeId}`);
  }

  const written: string[] = [];
  let skippedCount = 0;
  for (const { surface, index } of walkable) {
    if (interrupted) break;
    const captured = await captureSurface(withClicks(surface), index, {
      pass: "after",
      out: OUT,
      origin: url,
      serverUrl: url,
      change: changeId ?? "",
      now,
      headed,
      // A running instance may have no script or prompt file to edit, no uncommitted change to review and
      // no plan text to fill the editor. That is content it does not have, not a surface that
      // failed to arrive, so the setup's failure is named as a skip. An arrival or data failure
      // is still fatal: a surface that does not come up is what this command exists to report.
      // Clicks are asked for by name, so one that cannot be made fails, with a picture of the page.
      setupFailure: clicks.length > 0 ? "fatal" : "skip",
    });
    findings.push(...captured.findings);
    const name = fileNameOf(index, surface);
    if (captured.skipped !== undefined) {
      skippedCount++;
      console.log(`  ${name}: skipped — ${captured.skipped.reason}`);
    } else if (captured.path !== undefined) {
      written.push(captured.path);
      console.log(`  ${captured.path}`);
    } else {
      console.log(`  ${name}: nothing captured`);
    }
  }

  if (interrupted) return;

  // Drift is about the whole catalog; a run that chose surfaces is not asking.
  if (!filtered) await checkCoverage(changeId, findings);

  report(findings, written, walkable.length, skippedCount);
};

/** Drift, reported rather than failed: a page or change tab this instance offers without a
 * catalog entry is exactly the gap this tool exists to close, and a live instance is where it
 * shows first. The comparison run (`scripts/screens/screens.ts`) treats the same finding as fatal. */
const checkCoverage = async (changeId: string | undefined, findings: Finding[]): Promise<void> => {
  const routes = new Set(SURFACES.map((surface) => surface.route));
  const drift = (surface: string, detail: string): void => {
    findings.push({ surface, kind: "coverage", detail, fatal: false, pass: "after" });
  };
  try {
    const response = await fetch(`${url}/api/pages`);
    if (!response.ok) throw new Error(`/api/pages answered ${response.status}`);
    const body = (await response.json()) as { pages?: { id: string }[] };
    for (const page of body.pages ?? []) {
      if (routes.has(`/${page.id}`)) continue;
      drift(page.id, `/api/pages offers "${page.id}" and no catalog entry captures /${page.id}`);
    }
  } catch (error) {
    console.warn(
      `shot: could not check page coverage: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (changeId !== undefined) {
    try {
      const response = await fetch(`${url}/api/changes/${encodeURIComponent(changeId)}/tabs`);
      if (!response.ok) throw new Error(`the change's /tabs answered ${response.status}`);
      const body = (await response.json()) as { tabs?: { id: string }[] };
      for (const tab of body.tabs ?? []) {
        if (routes.has(changeRoute(tab.id))) continue;
        drift(
          tab.id,
          `a change's /tabs offers "${tab.id}" and no catalog entry captures ${changeRoute(tab.id)}`,
        );
      }
    } catch (error) {
      console.warn(
        `shot: could not check change-tab coverage: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
};

/** What the walk wrote and found; any fatal finding fails the command. */
const report = (
  findings: readonly Finding[],
  written: readonly string[],
  walkable: number,
  skippedCount: number,
): void => {
  const fatal = findings.filter((finding) => finding.fatal);
  console.log(
    `\n${written.length} of ${walkable} surfaces written to ${OUT}` +
      (skippedCount > 0 ? ` (${skippedCount} skipped)` : ""),
  );
  if (findings.length === 0) {
    console.log("no findings");
  } else {
    console.log(`${findings.length} finding(s):`);
    for (const finding of findings) {
      console.log(
        `  ${finding.fatal ? "fatal" : "note "}  ${finding.surface}: ${finding.kind}: ${finding.detail}`,
      );
    }
  }
  if (fatal.length > 0) {
    console.log(`\n${fatal.length} surface(s) did not arrive; the command fails.`);
    process.exitCode = 1;
  }
};

const main = async (): Promise<void> => {
  const token = `${Date.now().toString(36)}.${process.pid.toString(36)}`;
  const cleanUp = cleanupOnce(async (): Promise<void> => {
    const browser = takeActiveBrowser();
    if (browser !== undefined) await browser.close().catch(() => undefined);
    if (interrupted && outputOwned) await rm(OUT, { recursive: true, force: true });
    await releaseLock(LOCK, token);
  });
  installSignalCleanup(cleanUp, () => {
    interrupted = true;
  });
  const refused = await takeLock(LOCK, "shot", token);
  if (refused !== undefined) {
    console.error(refused);
    process.exitCode = 2;
    return;
  }
  try {
    await walk();
  } finally {
    await cleanUp();
  }
};

await main().catch((error: unknown) => {
  console.error(`shot: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
