/** "Import skill…": the skills that can be copied into a folder of a workspace's configuration or a
 * checkout's `.corvi/` — each program's own on the place's machine, and a checkout's — grouped by
 * the folder they are in. The ones picked are copied in; a copy is the place's own from then on. A
 * name the folder already has is shown, and not offered. */
import { type JSX, useEffect, useRef, useState } from "react";

import type { ImportableSkill } from "@corvi/contracts/config-files";
import type { ConfigPlace } from "./configFiles.ts";

/** Where the picked skills go: a place, and a folder in its root (`""` for its top). */
export type SkillImportTarget = {
  readonly place: ConfigPlace;
  /** The folder within the place's root, as the file API names it (`.corvi/skills` in a checkout). */
  readonly into: string;
  /** How the dialog names it. */
  readonly label: string;
  /** The names already in the folder. */
  readonly taken: ReadonlySet<string>;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const keyOf = (skill: Pick<ImportableSkill, "folder" | "name">): string => `${skill.folder}\n${skill.name}`;

export function ImportSkillsDialog({
  target,
  onClose,
  onImported,
}: {
  target: SkillImportTarget;
  onClose: () => void;
  /** The copies, by their paths in the root. */
  onImported: (paths: readonly string[]) => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const [skills, setSkills] = useState<readonly ImportableSkill[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const config = target.place.client.config.within(target.place.workspace);

  useEffect(() => {
    let alive = true;
    config
      .importableSkills(target.place.root)
      .then((found) => alive && setSkills(found.skills))
      .catch((error: unknown) => alive && setProblem(messageOf(error)));
    return () => {
      alive = false;
    };
  }, [target.place.id]);

  // By the folder they are in: two repositories of one name are two folders, shown by one label.
  const groups = new Map<string, ImportableSkill[]>();
  for (const skill of skills ?? []) groups.set(skill.folder, [...(groups.get(skill.folder) ?? []), skill]);
  const chosen = (skills ?? []).filter((skill) => picked.has(keyOf(skill)));
  // Two skills of one name cannot both go into one folder.
  const names = chosen.map((skill) => skill.name);
  const clash = names.find((name, index) => names.indexOf(name) !== index);

  const toggle = (skill: ImportableSkill): void => {
    const next = new Set(picked);
    if (next.has(keyOf(skill))) next.delete(keyOf(skill));
    else next.add(keyOf(skill));
    setPicked(next);
  };

  const importPicked = (): void => {
    setBusy(true);
    setProblem(null);
    config
      .importSkills(
        target.place.root,
        target.into,
        chosen.map(({ folder, name }) => ({ folder, name })),
      )
      .then((done) => onImported(done.paths))
      .catch((error: unknown) => {
        setProblem(messageOf(error));
        setBusy(false);
      });
  };

  return (
    <dialog
      ref={ref}
      className="import-skills-dialog"
      aria-label="Import skills"
      // Escape while the copy runs would leave it unanswered: the dialog stays until it is done.
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <h3>Import skills into {target.label}</h3>
      <p className="hint">
        A copy: it is yours to change from then on, and nothing keeps it in step with where it came from.
      </p>
      {skills === null && problem === null && <p className="hint">Looking for skills…</p>}
      {skills !== null && skills.length === 0 && (
        <p className="hint">No skills found in the programs' skill folders or the checkouts.</p>
      )}
      <div className="import-skills-list">
        {[...groups].map(([folder, found]) => (
          <fieldset key={folder}>
            <legend title={folder}>
              <code>{found[0]?.folderLabel ?? folder}</code>
            </legend>
            <ul>
              {found.map((skill) => {
                const taken = target.taken.has(skill.name);
                return (
                  <li key={keyOf(skill)}>
                    <label
                      title={[skill.description ?? "", ...(skill.problems ?? [])].filter(Boolean).join("\n")}
                    >
                      <input
                        type="checkbox"
                        checked={picked.has(keyOf(skill))}
                        disabled={taken || busy}
                        onChange={() => toggle(skill)}
                      />
                      <span className="name">{skill.name}</span>
                      {taken && <span className="hint">already here</span>}
                      {!taken && skill.description !== undefined && (
                        <span className="hint">{skill.description}</span>
                      )}
                      {(skill.problems?.length ?? 0) > 0 && (
                        <span className="warn"> ({skill.problems?.join("; ")})</span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        ))}
      </div>
      {clash !== undefined && (
        <p className="error">Two of the skills picked are named “{clash}”: pick one.</p>
      )}
      {problem !== null && <p className="error">{problem}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || chosen.length === 0 || clash !== undefined}
          onClick={importPicked}
        >
          {chosen.length <= 1 ? "Import" : `Import ${chosen.length}`}
        </button>
      </div>
    </dialog>
  );
}
