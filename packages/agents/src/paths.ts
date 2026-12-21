/** Path arithmetic the package shares, without Node: normalization and containment by path
 * components. Lexical only — `node`'s `resolvesWithin` is the one that follows links. */

/** `path` with empty and `.` components dropped and each `..` applied, `/`-separated. A relative
 * path keeps the `..` it cannot apply; an empty one is `.`. */
export const normalizePath = (path: string): string => {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  if (absolute) return `/${joined}`;
  return joined === "" ? "." : joined;
};

/** Whether `path` is `directory` or inside it, by path components once both are normalized: `\`
 * separates as `/` does (a session recorded on Windows), and `/a/bc` is not inside `/a/b`. */
export const isWithin = (directory: string, path: string): boolean => {
  const base = normalizePath(directory.replaceAll("\\", "/"));
  const candidate = normalizePath(path.replaceAll("\\", "/"));
  if (base === "/") return candidate.startsWith("/");
  return candidate === base || candidate.startsWith(`${base}/`);
};
