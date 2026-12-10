/**
 * What a file tree is asked to make or move: the path being named, and the request that does it.
 * The listing is told what changed, then the pane.
 */
import { useEffect, useRef, useState } from "react";
import { FilePlacedSchema, type FilePlaced } from "@corvi/contracts/integrations/review";
import { useChangeWireClient } from "../../app-root/sources/sources.ts";
import { reviewUrl } from "./reviewUrl.ts";
import type { TreeListingState } from "./useTreeListing.ts";

/** What is being named: a new file or folder (with where it starts), or a folder being renamed. */
export type Naming =
  | { readonly kind: "file" | "folder"; readonly start: string }
  | { readonly kind: "rename"; readonly folder: string };

export type PathNaming = {
  /** One at a time, so one field is open; null when nothing is being named. */
  readonly naming: Naming | null;
  readonly setNaming: (naming: Naming | null) => void;
  /** Make it. Rejects with the server's refusal, and what is being named stays. */
  readonly create: (kind: "file" | "folder", file: string) => Promise<void>;
  /** Move a folder, staged when `git`. Rejects as `create` does. */
  readonly renameFolder: (from: string, to: string, git: boolean) => Promise<void>;
};

/** Where a new file's name starts out: the folder of the file being looked at, ready to type into. */
export const newFileStart = (selected: string | null): string =>
  selected !== null && selected.includes("/") ? `${selected.slice(0, selected.lastIndexOf("/"))}/` : "";

export const usePathNaming = ({
  changeId,
  workspace,
  repo,
  listing,
  onCreated,
  onFolderRenamed,
}: {
  readonly changeId: string;
  readonly workspace: string | undefined;
  /** The repository, as the change names it; undefined for the change's own folder. */
  readonly repo: string | undefined;
  readonly listing: Pick<TreeListingState, "folderCreated" | "folderMoved">;
  readonly onCreated: (placed: FilePlaced, kind: "file" | "folder") => void;
  readonly onFolderRenamed: (from: string, to: string, placed: FilePlaced) => void;
}): PathNaming => {
  const wire = useChangeWireClient();
  const [naming, setNaming] = useState<Naming | null>(null);
  // An answer that lands after the tree is gone must not move the pane's focus.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const create = (kind: "file" | "folder", file: string): Promise<void> =>
    wire
      .request("POST", reviewUrl(`/ext/review/changes/${changeId}/file`, workspace), FilePlacedSchema, {
        body: { ...(repo === undefined ? {} : { path: repo }), file, ...(kind === "folder" ? { kind } : {}) },
      })
      .then((placed) => {
        if (!mounted.current) return;
        // An empty folder is not in git's list, so in a checkout the next thing is a file in it.
        setNaming(
          kind === "folder" && repo !== undefined ? { kind: "file", start: `${placed.file}/` } : null,
        );
        if (kind === "folder") listing.folderCreated(placed.file);
        onCreated(placed, kind);
      });

  const renameFolder = (from: string, to: string, git: boolean): Promise<void> =>
    wire
      .request(
        "POST",
        reviewUrl(`/ext/review/changes/${changeId}/file/rename`, workspace),
        FilePlacedSchema,
        {
          body: { ...(repo === undefined ? {} : { path: repo }), from, to, ...(git ? { git } : {}) },
        },
      )
      .then((placed) => {
        if (!mounted.current) return;
        setNaming(null);
        listing.folderMoved(from, placed.file);
        onFolderRenamed(from, placed.file, placed);
      });

  return { naming, setNaming, create, renameFolder };
};
