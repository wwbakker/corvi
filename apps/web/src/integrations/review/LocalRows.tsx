/**
 * The local-changes pane's rows: a file's status and its diff, and what an applied shelf reports.
 */
import { type JSX } from "react";
import { type ApplyShelfResultDto, type ShelfDto } from "@corvi/contracts/shelves";
import { type FileChange } from "@corvi/contracts/integrations/review";

/** The word for a status letter, so a row reads as English rather than as porcelain. */
export const statusWord = (letter: string): string =>
  ({
    M: "modified",
    A: "added",
    D: "deleted",
    R: "renamed",
    C: "copied",
    U: "conflicted",
    T: "type changed",
    "?": "untracked",
  })[letter] ?? "changed";

/** A diff, coloured the way every tool colours one. Rendered line by line rather than by a
 * library: a unified diff is already a line format, and the whole grammar is five prefixes. */
export function Diff({ text }: { text: string }): JSX.Element {
  if (!text.trim()) return <p className="hint">no textual difference — a binary file, or a mode change</p>;
  return (
    <pre className="diff">
      {text.split("\n").map((line, i) => {
        // Order matters: +++ and --- are file headers, not added and removed lines.
        const kind =
          line.startsWith("+++") || line.startsWith("---")
            ? "meta"
            : line.startsWith("@@")
              ? "hunk"
              : line.startsWith("+")
                ? "add"
                : line.startsWith("-")
                  ? "del"
                  : line.startsWith("diff ") ||
                      line.startsWith("index ") ||
                      line.startsWith("new ") ||
                      line.startsWith("deleted ")
                    ? "meta"
                    : "context";
        return (
          <span key={i} className={`line ${kind}`}>
            {line || " "}
          </span>
        );
      })}
    </pre>
  );
}

/** One row per changed file: what happened to it, and where it is. */
export function FileRow({
  file,
  staged,
  selected,
  onSelect,
}: {
  file: FileChange;
  staged: boolean;
  selected: boolean;
  onSelect: () => void;
}): JSX.Element {
  const letter = staged ? file.index : file.worktree;
  const parts = file.path.split("/");
  // Colour by what happened, not by the letter: a class name cannot be "?".
  const tone = { A: "add", "?": "add", D: "del", R: "move", C: "move", U: "conflict" }[letter] ?? "mod";
  return (
    // The full path in the tooltip, since the row may have had to shorten it.
    <button className={selected ? "file selected" : "file"} title={file.path} onClick={onSelect}>
      <span className={`mark ${tone}`}>{letter}</span>
      <span className="name">{parts.pop()}</span>
      {/* The directory is dimmed: two files with the same name are told apart by it, and it is
          not what you are looking for otherwise. */}
      {parts.length > 0 && <span className="dir">{parts.join("/")}</span>}
      <span className="what">
        {staged && <span className="tag">staged</span>}
        {file.from ? `${statusWord(letter)} from ${file.from}` : statusWord(letter)}
      </span>
    </button>
  );
}

/** What applying a shelf did, in a sentence. */
export const applied = (shelf: ShelfDto, outcome: ApplyShelfResultDto): { error: boolean; text: string } => {
  switch (outcome._tag) {
    case "Applied":
      return { error: false, text: `${shelf.repository}: "${shelf.name}" is back` };
    case "Conflicts":
      return {
        error: true,
        text: `${shelf.repository}: "${shelf.name}" conflicts in ${outcome.files.join(", ")} — resolve them; the shelf is kept`,
      };
    case "NotClean":
      return {
        error: true,
        text: `${shelf.repository} has uncommitted work: commit or shelve it before applying "${shelf.name}"`,
      };
    case "Rejected":
      return { error: true, text: `${shelf.repository}: "${shelf.name}" did not apply: ${outcome.reason}` };
  }
};
