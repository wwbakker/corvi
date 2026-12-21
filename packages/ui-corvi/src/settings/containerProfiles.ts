/** A container profile as the settings form edits it: its mounts and ports as the short lines a
 * person types. Pure, so the form and its test read one rule. */
import type { ContainerProfileDto, ContainerProfileMountDto } from "@corvi/contracts/runners";

/** A mount as one line: `source`, `source:target`, and `:ro` after either for read only. */
export const mountLine = (mount: ContainerProfileMountDto): string =>
  `${mount.source}${mount.target === undefined ? "" : `:${mount.target}`}${mount.readOnly === true ? ":ro" : ""}`;

/** The mount a line names. A line that is still being typed is kept as its source, so nothing typed
 * is lost; the server says what is wrong with it at save. */
export const mountOf = (line: string): ContainerProfileMountDto => {
  const parts = line.split(":");
  const readOnly = parts.length > 1 && parts.at(-1) === "ro";
  if (readOnly) parts.pop();
  const [source = "", ...target] = parts;
  return {
    source,
    ...(target.length > 0 ? { target: target.join(":") } : {}),
    ...(readOnly ? { readOnly: true } : {}),
  };
};

/** The ports a list of typed values names: whole numbers in range, the rest left out. */
export const portsOf = (values: readonly string[]): number[] =>
  values
    .map((value) => Number(value.trim()))
    .filter((port) => Number.isInteger(port) && port >= 1 && port <= 65535);

/** What a profile's container is made from, as the form's one choice. */
export type ProfileSource = "corvi" | "image" | "containerfile";

export const sourceOf = (profile: ContainerProfileDto): ProfileSource =>
  profile.image !== undefined ? "image" : profile.containerfile !== undefined ? "containerfile" : "corvi";

/** The profile with its source changed: an image and a Containerfile are one or the other. */
export const withSource = (
  profile: ContainerProfileDto,
  source: ProfileSource,
  value: string,
): ContainerProfileDto => {
  const { image: _image, containerfile: _containerfile, ...rest } = profile;
  return source === "image"
    ? { ...rest, image: value }
    : source === "containerfile"
      ? { ...rest, containerfile: value }
      : rest;
};
