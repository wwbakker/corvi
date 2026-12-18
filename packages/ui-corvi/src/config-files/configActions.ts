/** What the Configuration view does to its files beyond opening and saving one: a row's menu (turn
 * it on or off, copy it to another place, open the built-in it hides or reset to it), and the open
 * built-in's "Copy to". Each says what happened in the page's notice and has the tree read again. */
import { Effect } from "effect";

import { typeOf } from "@corvi/contracts/config-files";
import { writeField, writeYamlKey } from "@corvi/markdown/fields";
import type { FileEntry, HostMenuItem } from "@corvi/ui-file-browser/browser";
import { errorMessage, type FileBrowserError, type FileProvider } from "@corvi/ui-file-browser/provider";
import { builtinOf, copyPathIn, type ConfigPlace } from "./configFiles.ts";
import {
  BUILTIN,
  copyNameOf,
  copyTextOf,
  indexEntryOf,
  inSkill,
  renamedSkillText,
  skillEntryOf,
  SKILL_FILE,
  splitPath,
  type ConfigIndexes,
} from "./configTree.tsx";
import type { SkillImportTarget } from "./ImportSkillsDialog.tsx";
import type { OpenConfigFileState } from "./useOpenConfigFile.ts";

export type ConfigActions = {
  /** A row's menu: one entry selected, read by its index. */
  readonly menuItems: (entries: readonly FileEntry[]) => readonly HostMenuItem[];
  /** Copy the open built-in to a workspace, and open the copy. */
  readonly copyOpen: (to: ConfigPlace) => void;
  /** After a move in the tree: a skill's folder renamed gets its `name` rewritten to match, then
   * `follow` moves the open file, with the notice to show. */
  readonly afterMove: (from: string, to: string, follow: (said?: string) => void) => void;
};

export const configActions = ({
  places,
  indexes,
  provider,
  opened,
  say,
  refresh,
  importSkills,
}: {
  readonly places: readonly ConfigPlace[];
  readonly indexes: ConfigIndexes;
  /** The tree's provider: every place, and each workspace's own server's built-ins. */
  readonly provider: FileProvider;
  readonly opened: OpenConfigFileState;
  readonly say: (text: string) => void;
  readonly refresh: () => void;
  /** Ask which skills to copy into a workspace's folder. */
  readonly importSkills: (target: SkillImportTarget) => void;
}): ConfigActions => {
  const run = (effect: Effect.Effect<void, FileBrowserError>, done: () => void): void => {
    Effect.runPromise(
      Effect.match(effect, { onFailure: (error) => say(errorMessage(error)), onSuccess: done }),
    ).catch(() => undefined);
  };

  /** Copy a file (`<place id>/<path>`) to `to`; a built-in harness profile as `copyTextOf` says. */
  const copyOut = (from: string, to: string): Effect.Effect<void, FileBrowserError> => {
    const { place, rest } = splitPath(from);
    const builtin = places
      .concat(places.map(builtinOf))
      .some((one) => one.id === place && one.source === "builtin");
    return builtin && typeOf(rest) === "harness"
      ? Effect.flatMap(provider.read(from), (text) => provider.create(to, "file", copyTextOf(rest, text)))
      : provider.copy(from, to);
  };

  /** Turn a typed file on or off: its `enabled` rewritten in place (removed when on). */
  const toggle = (entry: FileEntry, on: boolean): void => {
    const turned = (text: string): string | undefined =>
      typeOf(entry.path) === "workflow"
        ? writeYamlKey(text, "enabled", on ? undefined : false)
        : writeField(text, "enabled", on ? undefined : false);
    // The open file with edits not yet saved: turned in the editor, saved with the rest.
    if (opened.open !== null && opened.dirty && opened.isOpen(entry.path)) {
      const next = turned(opened.open.draft);
      if (next === undefined) say(`${entry.path} does not read: fix it first`);
      else {
        opened.setDraft(next);
        say(`Turned ${on ? "on" : "off"} in the editor: save to keep it`);
      }
      return;
    }
    const turn = Effect.gen(function* () {
      const text = yield* provider.read(entry.path);
      const next = turned(text);
      if (next === undefined) return `${entry.path} does not read: fix it first`;
      yield* provider.write(entry.path, next);
      return `${entry.path} turned ${on ? "on" : "off"}`;
    });
    Effect.runPromise(Effect.catch(turn, (error) => Effect.succeed(errorMessage(error))))
      .then((said) => {
        say(said);
        refresh();
        if (opened.isOpen(entry.path)) opened.cancel();
      })
      .catch(() => undefined);
  };

  /** Delete a workspace's file that hides a built-in, so the built-in is read again. A stored key
   * of the file itself then names nothing: said before, not rewritten. */
  const resetToBuiltin = (path: string, builtinKey: string, ownKey: string): void => {
    const asked =
      `Reset to ${builtinKey}? ${splitPath(path).rest} is deleted and ${builtinKey} is read in its place. ` +
      `A choice that stored ${ownKey} will then name nothing. This cannot be undone.`;
    if (!window.confirm(asked)) return;
    run(provider.delete(path), () => {
      if (opened.isOpen(path)) opened.close();
      say(`Reset to ${builtinKey}`);
      refresh();
    });
  };

  /** A workspace folder's "Import skill…" (a skill's own folder is no place for one). */
  const folderItems = (entry: FileEntry): readonly HostMenuItem[] => {
    const { place, rest } = splitPath(entry.path);
    const at = places.find((one) => one.id === place);
    if (at === undefined || at.source !== "workspace" || inSkill(indexes.get(place)?.skills, rest)) return [];
    const taken = new Set(
      (indexes.get(place)?.skills ?? [])
        .filter((skill) => skill.path.slice(0, Math.max(0, skill.path.lastIndexOf("/"))) === rest)
        .map((skill) => skill.name),
    );
    return [
      {
        label: "Import skill…",
        separatorBefore: true,
        run: () =>
          importSkills({
            place: at,
            into: rest,
            label: rest === "" ? at.label : `${at.label}/${rest}`,
            taken,
          }),
      },
    ];
  };

  const menuItems = (entries: readonly FileEntry[]): readonly HostMenuItem[] => {
    if (entries.length !== 1) return [];
    const [entry] = entries;
    if (entry?.kind === "directory") return folderItems(entry);
    const found = entry === undefined ? undefined : indexEntryOf(indexes, entry.path);
    if (entry === undefined || found === undefined) return [];
    const on = found.enabled === false;
    const { place, rest } = splitPath(entry.path);
    const copies = places
      .filter((other) => other.id !== place && other.source !== "builtin")
      .flatMap((other) => {
        const to = copyPathIn(place === BUILTIN ? copyNameOf(rest) : rest);
        return to === undefined ? [] : [{ other, to }];
      })
      .map(({ other, to }, index): HostMenuItem => ({
        label: `Copy to ${other.label}`,
        separatorBefore: index === 0,
        run: () =>
          run(copyOut(entry.path, `${other.id}/${to}`), () => {
            say(`Copied to ${other.label} as ${to}`);
            refresh();
          }),
      }));
    // A built-in is read-only: copying it is how it is changed, or turned on.
    if (place === BUILTIN) return copies;
    // A file hides the built-in of its type and identity: the same path, among its own server's
    // built-ins. It opens with the way back to the file.
    const shadows = found.shadows;
    const own = places.find((one) => one.id === place);
    const hiding: readonly HostMenuItem[] =
      shadows === undefined || own === undefined
        ? []
        : [
            {
              label: "Open the built-in",
              separatorBefore: true,
              run: () => {
                // The tree's Built-in when it is the same server's (its row is there), else the
                // workspace's own server's.
                const shipped =
                  places.find((one) => one.source === "builtin" && one.client === own.client) ??
                  builtinOf(own);
                opened.showFrom(shipped, rest, { place: own, rest });
              },
            },
            { label: "Reset to built-in", run: () => resetToBuiltin(entry.path, shadows.key, found.key) },
          ];
    return [
      { label: on ? "Turn on" : "Turn off", run: () => toggle(entry, on), separatorBefore: true },
      ...hiding,
      ...copies,
    ];
  };

  const copyOpen = (to: ConfigPlace): void => {
    const { open } = opened;
    if (open === null) return;
    const target = copyPathIn(copyNameOf(open.file.path));
    if (target === undefined) return;
    run(copyOut(`${open.file.place.id}/${open.file.path}`, `${to.id}/${target}`), () => {
      refresh();
      // The copy opens, and then says where it came from: opening clears the notice.
      opened
        .load(to, target)
        .then((next) => next !== null && opened.replace(next, `Copied to ${to.label} as ${target}`))
        .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)));
    });
  };

  /** A skill whose folder was renamed is broken until its `name` says the new one: rewritten, and
   * then `follow` moves the open file (with the notice to show). In the editor when its SKILL.md
   * is open with edits (saved with them); else on disk first, so an open SKILL.md is read again
   * at its new place with the new name. Anything else moved is followed at once. */
  const afterMove = (from: string, to: string, follow: (said?: string) => void): void => {
    if (skillEntryOf(indexes, from) === undefined) {
      follow();
      return;
    }
    const skillFile = `${to}/${SKILL_FILE}`;
    const name = to.slice(to.lastIndexOf("/") + 1);
    if (opened.open !== null && opened.dirty && opened.isOpen(`${from}/${SKILL_FILE}`)) {
      // Moved without a new name (`skills/review` to `team/review`): nothing to rewrite or say.
      const next = renamedSkillText(opened.open.draft, to);
      if (next === undefined) {
        follow();
        return;
      }
      follow(`Renamed the skill to ${name} in the editor: save to keep it`);
      opened.updateDraft((draft) => renamedSkillText(draft, to) ?? draft);
      return;
    }
    const rename = Effect.gen(function* () {
      const text = yield* provider.read(skillFile);
      const next = renamedSkillText(text, to);
      if (next === undefined) return undefined;
      yield* provider.write(skillFile, next);
      return `Renamed the skill to ${name}`;
    });
    Effect.runPromise(
      Effect.catch(rename, (error) =>
        Effect.succeed(`The folder moved, but its name was not rewritten: ${errorMessage(error)}`),
      ),
    )
      .then((said) => {
        refresh();
        follow(said);
      })
      .catch(() => undefined);
  };

  return { menuItems, copyOpen, afterMove };
};
