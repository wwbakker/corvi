import { type JSX, useState } from "react";
import type { ShelfDto } from "@corvi/contracts/shelves";
import { sizeOf } from "./ShelveDialog.tsx";

/**
 * The work put aside in this change: each shelf's name opens its patch, Apply puts it back on a
 * clean checkout, and Delete asks once — the second click is the one that deletes. A finished
 * change's shelves are a record: listed, not applied or deleted. Nothing is drawn when there are
 * none.
 */
export function ShelvesList({
  shelves,
  viewing,
  finished,
  busy,
  onView,
  onApply,
  onDelete,
}: {
  shelves: readonly ShelfDto[];
  /** The shelf whose patch the pane beside the list shows. */
  viewing: string | null;
  finished: boolean;
  /** A shelf is being applied or deleted: the others wait. */
  busy: boolean;
  onView: (shelf: ShelfDto) => void;
  onApply: (shelf: ShelfDto) => void;
  onDelete: (shelf: ShelfDto) => void;
}): JSX.Element | null {
  // Which shelf is one click from being deleted.
  const [deleting, setDeleting] = useState<string | null>(null);
  if (shelves.length === 0) return null;
  return (
    <div className="group shelves">
      <h4>Shelves</h4>
      {shelves.map((shelf) => (
        <div key={shelf.id} className={viewing === shelf.id ? "shelf selected" : "shelf"}>
          <button
            type="button"
            className="shelf-name"
            title={shelf.files.map((file) => file.path).join("\n")}
            onClick={() => onView(shelf)}
          >
            {shelf.name}
          </button>
          <span
            className="shelf-meta"
            title={`${shelf.reason === "cancel" ? "shelved by cancelling" : "shelved by hand"}, ${sizeOf(shelf.patchBytes)}`}
          >
            {shelf.repository} · {shelf.files.length} file{shelf.files.length === 1 ? "" : "s"}
          </span>
          {!finished && (
            <>
              <button
                type="button"
                disabled={busy}
                title="put this work back on the clean checkout"
                onClick={() => onApply(shelf)}
              >
                Apply
              </button>
              {deleting === shelf.id ? (
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  title="the work on this shelf is gone for good"
                  onClick={() => {
                    // One arm, one act: a delete that fails has to be armed again.
                    setDeleting(null);
                    onDelete(shelf);
                  }}
                >
                  Delete for good
                </button>
              ) : (
                <button type="button" disabled={busy} onClick={() => setDeleting(shelf.id)}>
                  Delete
                </button>
              )}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
