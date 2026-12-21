/** A design principle or a design decision as its file says it: one node of a tree of reasons.
 *
 * A `*.principle.md` is a root: what the project values, and nothing it follows from. A
 * `*.decision.md` is a concept or a concrete choice, and says what it follows from (`from`: each
 * parent named by a reference and the reason it leads here). Either may say what was true when it was
 * made (`context`), so a reader can tell when that has stopped being true. Both share one namespace: a
 * `from` names a principle or a decision alike.
 *
 * This reads one file's shape; what a file's references name, and what is wrong with the whole
 * (a reason left out, a cycle), is `./graph`'s. Pure and browser-safe. */
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { fieldSpecs, type FieldEntry, type FieldSpec } from "@corvi/markdown/fields";
import {
  mergeScopedFiles,
  type ScopedDiscovery,
  type ScopedFileInput,
  type ScopedParse,
} from "@corvi/markdown/scoped";

/** The two file types of the tree. */
export type PrincipleKind = "principle" | "decision";

/** One parent a node follows from: a reference to it, and why it leads here. */
export type PrincipleLink = {
  readonly id: string;
  readonly because: string;
};

/** What one file says. */
export type PrincipleNode = {
  readonly kind: PrincipleKind;
  /** One sentence: what the map and the tree show. */
  readonly summary: string;
  /** What was true when the choice was made; left out when nothing in particular was. */
  readonly context?: string;
  readonly from: readonly PrincipleLink[];
  /** A principle's place among the roots where they trade off: lower comes first. */
  readonly priority?: number;
  /** When `context` was last checked against how things are (`YYYY-MM-DD`). */
  readonly reviewed?: string;
  /** The Markdown below the frontmatter. */
  readonly body: string;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : undefined;

/** A day as `reviewed:` writes it (`YYYY-MM-DD`, in UTC). */
export const isoDate = (at: Date): string => at.toISOString().slice(0, 10);

/** A `YYYY-MM-DD` date as written, or as a YAML reader took it (a `Date`). A day the calendar does
 * not have (`2026-02-30`, `2026-18-12`) is none. */
const dateOf = (value: unknown): string | undefined => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return isoDate(value);
  if (typeof value !== "string") return undefined;
  const written = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(written);
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return isoDate(new Date(Date.UTC(year, month - 1, day))) === written ? written : undefined;
};

/** The node a file's text says, or why it is none. A reason left empty, a decision that follows from
 * nothing and a principle that follows from something are the graph's to say: the file is still a
 * node others can name. */
export const parsePrincipleFile = (source: string, kind: PrincipleKind): ScopedParse<PrincipleNode> => {
  const split = splitFrontmatter(source);
  if (split === undefined) return { reasons: ["no frontmatter: summary goes between --- lines"] };
  const fields = split.fields ?? {};
  if (typeof fields !== "object" || Array.isArray(fields))
    return { reasons: ["the frontmatter is not a set of fields"] };
  const record = fields as Record<string, unknown>;
  const reasons: string[] = [];
  const summary = text(record["summary"]);
  if (summary === undefined || summary === "") reasons.push("summary: one sentence is required");
  const context = text(record["context"] ?? "");
  if (context === undefined) reasons.push("context: text, or left out");
  const priority = record["priority"];
  if (priority !== undefined && (typeof priority !== "number" || !Number.isFinite(priority)))
    reasons.push("priority: a number");
  const reviewed = dateOf(record["reviewed"]);
  if (record["reviewed"] !== undefined && reviewed === undefined)
    reasons.push("reviewed: a date, YYYY-MM-DD");
  const from: PrincipleLink[] = [];
  const written = record["from"];
  if (written !== undefined && written !== null) {
    if (!Array.isArray(written)) reasons.push("from: a list of { id, because }");
    else
      written.forEach((entry: unknown, index) => {
        const link =
          typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : undefined;
        const id = text(link?.["id"]);
        if (link === undefined || id === undefined || id === "") {
          reasons.push(`from ${index + 1}: an id is required`);
          return;
        }
        from.push({ id, because: text(link["because"]) ?? "" });
      });
  }
  if (reasons.length > 0) return { reasons };
  return {
    value: {
      kind,
      summary: summary ?? "",
      ...(context === undefined || context === "" ? {} : { context }),
      from,
      ...(typeof priority === "number" ? { priority } : {}),
      ...(reviewed === undefined ? {} : { reviewed }),
      body: split.body,
    },
  };
};

/** One file of the tree as discovery takes it: its type with it. */
export type PrincipleFileInput = ScopedFileInput & {
  readonly kind: PrincipleKind;
  readonly text: string;
};

/** Every principle and decision, merged as one namespace: a repository's node shadows a
 * workspace's of the same identity, whichever type each is. */
export const mergePrincipleFiles = <F extends PrincipleFileInput>(
  files: readonly F[],
): ScopedDiscovery<PrincipleNode, F> =>
  mergeScopedFiles(files, (file) => parsePrincipleFile(file.text, file.kind));

const summary: FieldEntry = {
  required: true,
  about: "One sentence: what the map lists and the tree shows for this node.",
  input: { kind: "text", note: "one sentence" },
};

const context: FieldEntry = {
  required: false,
  about:
    "What is true now — constraints, scale, experience, environment — that leads here. Not a guess at the future: when reality stops matching this, the node needs rethinking. Leave it out when nothing in particular does.",
  input: { kind: "text", note: "a few sentences", multiline: true },
};

const reviewed: FieldEntry = {
  required: false,
  about:
    "When `context` was last checked against how things are (`YYYY-MM-DD`). A node with a context never reviewed, or not for a year, is marked: does its context still hold?",
  input: { kind: "text", note: "YYYY-MM-DD" },
};

const body: FieldEntry = {
  required: false,
  about:
    "Below the frontmatter: a short `## Trade-off`, and links to the guides, rules and code that carry it out. Keep it scannable.",
  input: { kind: "body", note: "free Markdown" },
};

/** A principle's fields. */
export const principleFields: readonly FieldSpec[] = fieldSpecs({
  summary,
  context,
  priority: {
    required: false,
    about:
      "Where principles trade off, the lower number wins; the map and the tree list roots in this order.",
    input: { kind: "text", note: "a number, 1 first" },
  },
  reviewed,
  body,
});

/** A decision's fields. */
export const decisionFields: readonly FieldSpec[] = fieldSpecs({
  summary,
  from: {
    required: true,
    about:
      "What this follows from: each entry names a principle or decision (`id`: a name, a path or a prefixed key) and says why it leads here (`because`, never empty). The first is its place in the tree.",
    input: { kind: "list", note: "{ id, because }" },
  },
  context,
  reviewed,
  body,
});
