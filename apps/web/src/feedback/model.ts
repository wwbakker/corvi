/**
 * What the Feedback page and the new-feedback dialog share: the vocabularies, how typed tags are
 * read, how images arrive (a file picker, a drop, a paste), and the repositories an entry takes
 * from a change.
 */
import type { ClipboardEvent } from "react";
import type { CheckoutSpecDto } from "@corvi/contracts/api";
import type { FeedbackKind, FeedbackStatus } from "@corvi/contracts/feedback";
import type { Selection } from "../app-root/api.ts";
import { clipboardFileName } from "../terminals/client/payload.ts";

export const KINDS: readonly FeedbackKind[] = ["issue", "improvement", "idea"];
export const STATUSES: readonly FeedbackStatus[] = ["open", "done", "dismissed"];

/** What the repository editor calls the branch a change made from an entry gets. */
export const NEW_CHANGE_BRANCH = "the new change's branch";

/** An image on its way to an entry. */
export type ImageFile = { readonly name: string; readonly blob: Blob };

export const parseTags = (raw: string): string[] => [
  ...new Set(
    raw
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag !== ""),
  ),
];

export const imageFilesFrom = (list: FileList | readonly File[]): ImageFile[] =>
  Array.from(list)
    .filter(
      (file) => file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(file.name),
    )
    .map((file) => ({
      name: file.name || clipboardFileName(file.type || "image/png", new Date()),
      blob: file,
    }));

export const pastedImagesFrom = (event: ClipboardEvent): ImageFile[] => {
  const files: ImageFile[] = [];
  for (const item of Array.from(event.clipboardData.items)) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const name =
      file.name && file.name !== "image.png" ? file.name : clipboardFileName(file.type, new Date());
    files.push({ name, blob: file });
  }
  return files;
};

/** A stored spec as the repository editor edits it. */
export const selectionOf = (spec: CheckoutSpecDto): Selection => ({
  path: spec.path,
  location: spec.location,
  branch: { ...spec.branch },
  ...(spec.base !== undefined ? { base: spec.base } : {}),
  ...(spec.target !== undefined ? { target: spec.target } : {}),
});

/** What an entry written from a change takes of one of its checkouts — the server's rule for an
 * agent's entry, so the dialog proposes the same: the repository and its branches, as a new
 * worktree on the new change's own branch. */
export const repositoryFrom = (checkout: CheckoutSpecDto): Selection => ({
  path: checkout.path,
  location: "new",
  branch: { kind: "change" },
  ...(checkout.base !== undefined ? { base: checkout.base } : {}),
  ...(checkout.target !== undefined ? { target: checkout.target } : {}),
});

/** The repository editor's three edits on a list of specs, for a caller that holds the list in
 * state: add a path as a new worktree on the change's branch, drop one, patch one. */
export const addRepository = (repos: readonly Selection[], path: string): Selection[] =>
  repos.some((r) => r.path === path)
    ? [...repos]
    : [...repos, { path, location: "new", branch: { kind: "change" } }];

export const removeRepository = (repos: readonly Selection[], path: string): Selection[] =>
  repos.filter((r) => r.path !== path);

export const patchRepository = (
  repos: readonly Selection[],
  path: string,
  patch: Partial<Selection>,
): Selection[] => repos.map((r) => (r.path === path ? { ...r, ...patch } : r));
