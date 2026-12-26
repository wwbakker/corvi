/** What the server's own log says of when: a time on every line it writes, and one line for every
 * request that changed something.
 *
 * The desktop app pipes the server's stdout and stderr straight into its log. The agents'
 * extensions already start their lines with `[ISO time]`; the server's own lines had no time at
 * all, so what happened in which order had to be reconstructed from file times and transcripts. */
import { format } from "node:util";

/** Every line of `text` with the time in front, in the form the extensions' lines have. A message
 * of several lines (a stack trace) gets it on each, so any one line can be placed. */
export const stamped = (text: string, at: Date): string => {
  const stamp = `[${at.toISOString()}] `;
  return text
    .split("\n")
    .map((line) => `${stamp}${line}`)
    .join("\n");
};

/** Put the time in front of what `console` writes from here on. Called once, by the server's
 * entrypoint: a test or a script that imports server code keeps its plain output. */
export const installLogStamps = (): void => {
  for (const method of ["log", "info", "warn", "error"] as const) {
    const write = console[method].bind(console);
    console[method] = (...args: unknown[]): void => write(stamped(format(...args), new Date()));
  }
};

/** A request the server answered, as the transport saw it. */
export type AnsweredRequest = {
  readonly method: string;
  readonly pathname: string;
  readonly status: number;
};

/** The agents' status reports, one every few seconds from each agent that works, and the pages' that
 * they are used. They say nothing that orders events, and would bury the lines that do. */
const HEARTBEATS: readonly string[] = ["/api/terminals/status", "/api/desk"];

/** The log line for a request that may have changed something, or undefined for one that only
 * read (or only reported a status). The method, the path and the answer's status: the path names
 * the change, and neither the query nor the body is here, so no token reaches the log. */
export const requestLine = ({ method, pathname, status }: AnsweredRequest): string | undefined =>
  method === "GET" || method === "HEAD" || method === "OPTIONS" || HEARTBEATS.includes(pathname)
    ? undefined
    : `${method} ${pathname} ${status}`;

/** Write that line, when there is one. */
export const logAnswered = (answered: AnsweredRequest): void => {
  const line = requestLine(answered);
  if (line !== undefined) console.log(line);
};
