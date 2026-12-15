/**
 * The one-time conversion to typed file names: a configuration file's type used to be the folder
 * it was in (`actions/brief.md`); now it is its double extension (`brief.prompt.md`), and no folder
 * name has meaning. Each file directly in one of the old folders — Global's beside the config file,
 * and each workspace's own — is given its kind's extension and stays where it is. An action becomes
 * a script (`.script.md`) when its `kind:` is `command`, a prompt (`.prompt.md`) otherwise; one
 * whose frontmatter does not read is left as it is, and said so.
 *
 * Done once, recorded as `typedFilesConverted` in the config file: a plain `.md` made in those
 * folders afterwards is just a file. A name already taken is left alone (said on stderr), and a
 * file that already has a type extension is not touched. A new workspace starts empty: nothing is
 * made for it. A checkout's `.corvi/` is not converted: repository files never used the old layout.
 *
 * Runs at server start inside the config file's serialized mutation, before Global's files are
 * retired (`config-files/server/retireGlobal.ts`).
 */
import { existsSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_FILE_EXTENSIONS, typeOf, type ConfigFileType } from "@corvi/contracts/config-files";
import type { ConfigFile } from "@corvi/configuration/config";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";

/** Each old folder, the extension its files had, and the type they are. */
const OLD_FOLDERS: readonly {
  readonly folder: string;
  readonly extension: string;
  /** The type its files are, or how to tell from a file's text. */
  readonly type: ConfigFileType | ((text: string) => ConfigFileType | undefined);
}[] = [
  { folder: "actions", extension: ".md", type: actionTypeOf },
  { folder: "harnesses", extension: ".md", type: "harness" },
  { folder: "subagents", extension: ".md", type: "subagent" },
  { folder: "workflow-steps", extension: ".md", type: "step" },
  { folder: "workflow-templates", extension: ".yaml", type: "workflow" },
];

/** An old action file's type, by the `kind:` its frontmatter says: none when that does not read. */
function actionTypeOf(text: string): ConfigFileType | undefined {
  const fields = splitFrontmatter(text)?.fields as { kind?: unknown } | undefined;
  if (fields?.kind === "command") return "script";
  if (fields?.kind === "prompt") return "prompt";
  return undefined;
}

/** The directories that may hold old folders: the config directory and each workspace's. */
const rootsOf = (configDir: string): readonly string[] => {
  let workspaces: readonly string[];
  try {
    workspaces = readdirSync(join(configDir, "workspaces"));
  } catch {
    workspaces = [];
  }
  return [configDir, ...workspaces.map((id) => join(configDir, "workspaces", id))];
};

const readIfText = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Give every old-named file under `configDir` its type extension, in place. */
const convertToTypedFiles = (configDir: string): void => {
  for (const root of rootsOf(configDir)) {
    for (const { folder, extension, type } of OLD_FOLDERS) {
      const dir = join(root, folder);
      let names: readonly string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith(extension) || name.length === extension.length) continue;
        if (typeOf(name) !== undefined) continue;
        const from = join(dir, name);
        if (!isFile(from)) continue;
        const typed = typeof type === "string" ? type : type(readIfText(from));
        if (typed === undefined) {
          console.error(`${from} was not renamed: its kind (command or prompt) does not read`);
          continue;
        }
        const to = join(dir, `${name.slice(0, -extension.length)}${CONFIG_FILE_EXTENSIONS[typed]}`);
        if (existsSync(to)) {
          console.error(`${from} was not renamed to its typed name: ${to} is already there`);
          continue;
        }
        try {
          renameSync(from, to);
        } catch (error) {
          console.error(`${from} could not be renamed to ${to}: ${String(error)}`);
        }
      }
    }
  }
};

/** The config file after the conversion: the same object when it was done before; otherwise the
 * files are renamed (a side effect) and the record says so. */
export const withTypedFiles = (current: ConfigFile, configDir: string): ConfigFile => {
  if (current.typedFilesConverted === true) return current;
  convertToTypedFiles(configDir);
  return { ...current, typedFilesConverted: true };
};
