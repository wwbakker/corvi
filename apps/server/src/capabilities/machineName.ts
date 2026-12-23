import { hostname } from "node:os";

/** What this machine calls itself, as a page or a list shows it. */
export const machineName = (): string => hostname().replace(/\.local$/, "");
