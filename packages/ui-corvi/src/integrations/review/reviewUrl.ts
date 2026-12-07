/** The review extension's routes live under its own namespace, and a request names the workspace
 * the change belongs to, so the server's git calls inherit the right environment. */
export const reviewUrl = (path: string, workspace?: string): string =>
  workspace ? `${path}${path.includes("?") ? "&" : "?"}workspace=${encodeURIComponent(workspace)}` : path;
