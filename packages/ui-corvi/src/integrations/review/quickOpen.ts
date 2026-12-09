/**
 * Quick open's filter: which paths a query picks, and in what order. A query matches a path when
 * its characters appear in it in order, case ignored — `rvfl` finds `review/files.ts`. What ranks
 * a match is what a person typing a name means: the characters landing in the file's own name
 * rather than its folders, runs of them together, and starts of words; a shorter path wins a tie.
 */

/** One path the query picks: how well, and which of its characters matched, for highlighting. */
export type FuzzyMatch = { readonly score: number; readonly positions: readonly number[] };

/** Where a word starts: the path's start, after a separator, or a capital after a lower case. A
 * dot is not a separator: what follows it is mostly an extension, which nobody types to mean a file. */
const startsWord = (path: string, index: number): boolean => {
  if (index === 0) return true;
  const before = path[index - 1]!;
  if ("/-_ ".includes(before)) return true;
  const here = path[index]!;
  return before === before.toLowerCase() && here !== here.toLowerCase();
};

/** The query's characters in `path`, from `from` on, each where it is first found — preferring,
 * for each, a start of a word before the next character would otherwise land. */
const positionsIn = (lower: string, path: string, needle: string, from: number): number[] | undefined => {
  const positions: number[] = [];
  let at = from;
  for (let i = 0; i < needle.length; i++) {
    const char = needle[i]!;
    const first = lower.indexOf(char, at);
    if (first === -1) return undefined;
    // A word start for this character a little further on reads better than a stray middle
    // letter, provided the rest of the query still fits after it.
    let chosen = first;
    if (!startsWord(path, first) && positions.at(-1) !== first - 1) {
      for (let j = first + 1; j < lower.length; j++) {
        if (lower[j] === char && startsWord(path, j)) {
          if (fits(lower, needle.slice(i + 1), j + 1)) chosen = j;
          break;
        }
      }
    }
    positions.push(chosen);
    at = chosen + 1;
  }
  return positions;
};

/** Whether `needle` is a subsequence of `lower` from `from` on. */
const fits = (lower: string, needle: string, from: number): boolean => {
  let at = from;
  for (const char of needle) {
    at = lower.indexOf(char, at);
    if (at === -1) return false;
    at += 1;
  }
  return true;
};

/** How well a query picks a path, or undefined when it does not. An empty query picks everything,
 * shortest first. */
export const fuzzyMatch = (query: string, path: string): FuzzyMatch | undefined => {
  const needle = query.replace(/\s+/g, "").toLowerCase();
  if (needle === "") return { score: -path.length / 1000, positions: [] };
  const lower = path.toLowerCase();
  const nameStart = path.lastIndexOf("/") + 1;
  // In the file's own name when it all fits there; across the folders otherwise.
  const positions =
    (!needle.includes("/") && fits(lower, needle, nameStart)
      ? positionsIn(lower, path, needle, nameStart)
      : undefined) ?? positionsIn(lower, path, needle, 0);
  if (positions === undefined) return undefined;
  let score = 0;
  positions.forEach((at, i) => {
    score += 1;
    if (at >= nameStart) score += 2;
    if (startsWord(path, at)) score += 6;
    if (i > 0 && positions[i - 1] === at - 1) score += 4;
  });
  // The name exactly, or the start of it, is the file meant.
  const name = lower.slice(nameStart);
  if (name === needle || name.replace(/\.[^.]*$/, "") === needle) score += 20;
  else if (name.startsWith(needle)) score += 8;
  return { score: score - path.length / 1000, positions };
};

/** The best `limit` of `candidates` for a query, best first. */
export const rankPaths = <A extends { readonly path: string }>(
  query: string,
  candidates: readonly A[],
  limit: number,
): readonly (A & { readonly match: FuzzyMatch })[] => {
  const matched: (A & { readonly match: FuzzyMatch })[] = [];
  for (const candidate of candidates) {
    const match = fuzzyMatch(query, candidate.path);
    if (match) matched.push({ ...candidate, match });
  }
  matched.sort((a, b) => b.match.score - a.match.score || a.path.localeCompare(b.path));
  return matched.slice(0, limit);
};
