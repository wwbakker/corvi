/** What the installer is asked to do. It imports nothing, since it runs before `node_modules` is there. */

export const USAGE = "usage: bun apps/desktop/src/install.ts install [--in-place <bundle>]|uninstall";

export type Asked =
  | { readonly to: "install"; readonly inPlace?: string }
  | { readonly to: "uninstall" }
  | { readonly to: "help" }
  | { readonly to: "refuse"; readonly why: string };

/** Reads every word, so that nothing is installed or removed for somebody who asked something else. */
export const askedOf = (args: readonly string[]): Asked => {
  if (args.includes("--help") || args.includes("-h")) return { to: "help" };
  const refuse = (why: string): Asked => ({ to: "refuse", why });
  const [command, ...rest] = args;
  if (command === undefined) return refuse("say whether to install or uninstall");
  if (command !== "install" && command !== "uninstall") return refuse(`unknown command ${command}`);
  const [option, bundle, ...more] = rest;
  if (option === undefined) return { to: command };
  if (command === "uninstall" || option !== "--in-place") return refuse(`${command} does not take ${option}`);
  if (bundle === undefined || bundle === "" || bundle.startsWith("-"))
    return refuse("--in-place needs the bundle to replace");
  if (more[0] !== undefined) return refuse(`install does not take ${more[0]}`);
  return { to: "install", inPlace: bundle };
};
