/** What the server's own machine is called on a page: this machine, when the page is open on it, and its
 * name when it is open on another. */
import { createContext, useContext } from "react";

export type Here = {
  /** At the start of a line, or as a tab. */
  readonly title: string;
  /** Inside a sentence. */
  readonly name: string;
};

export const THIS_MACHINE: Here = { title: "This machine", name: "this machine" };

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** Whether the page is open at an address only the server's own machine reaches. */
export const isOpenHere = (): boolean => LOOPBACK.test(window.location.hostname);

export const hereOf = (machineName: string): Here =>
  isOpenHere() ? THIS_MACHINE : { title: machineName, name: machineName };

/** Given by a page that knows the machine's name. */
export const HereContext = createContext<Here>(THIS_MACHINE);

export const useHere = (): Here => useContext(HereContext);
