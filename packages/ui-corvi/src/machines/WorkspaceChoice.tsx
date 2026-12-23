import type { JSX } from "react";

/** A workspace of the server, as the page names it. */
export type NamedWorkspace = { readonly id: string; readonly name: string };

/** Which workspaces may use a machine. */
export function WorkspaceChoice({
  workspaces,
  chosen,
  disabled = false,
  onChange,
}: {
  readonly workspaces: readonly NamedWorkspace[];
  readonly chosen: readonly string[];
  readonly disabled?: boolean;
  readonly onChange: (chosen: readonly string[]) => void;
}): JSX.Element {
  return (
    <span className="workspace-choice" role="group" aria-label="workspaces that may use it">
      {workspaces.map(({ id, name }) => (
        <label key={id}>
          <input
            type="checkbox"
            checked={chosen.includes(id)}
            disabled={disabled}
            onChange={(event) =>
              onChange(event.target.checked ? [...chosen, id] : chosen.filter((one) => one !== id))
            }
          />
          {name}
        </label>
      ))}
    </span>
  );
}
