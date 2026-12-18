/** What a harness declares about Corvi's extension when its program finds plugins only in its own
 * folder: the link `bun run extension:install:<id>` makes there, and what the link must reach. The
 * inspection of an install is `../node/globalExtensions.ts`'s. */

/** One global extension, as its harness declares it. */
export type GlobalExtension = {
  /** The harness id, which also names its install command (`extension:install:<name>`). */
  readonly name: string;
  /** What a problem calls it ("opencode plugin"). */
  readonly label: string;
  /** What the install is called in the plugin directory. */
  readonly installedName: string;
  /** What the link's target must be: one entry file, or a plugin directory. */
  readonly target: "file" | "directory";
  /** What a directory target must hold. */
  readonly requiredFiles: readonly string[];
  /** The variable that names the plugin directory instead of its default. */
  readonly dirVariable: string;
  /** The plugin directory under a home directory, when the variable is not set. */
  readonly defaultDir: (home: string) => string;
};

/** The name of a global extension: its harness id. */
export type GlobalExtensionName = string;
