/**
 * The container backend: a session's program run in a container of its own, by `docker` or
 * `podman`, under the same pty a host session has.
 *
 * The runtime's client is what the pty runs (`run --interactive --tty`), so the byte stream, the
 * replay ring and the OSC parsing are the host backend's, unchanged. Everything here is the
 * argument list and the reads around it, kept pure so they are tested without a runtime.
 *
 * A container is an environment, not a sandbox: it is given the directories its opener names, at
 * the paths they have on the worker, and runs as the worker's user so the files it writes are that
 * user's. Nothing of the worker's home is mounted unless the opener names it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";

import type { ContainerMount, EnvironmentImage, SessionContainer } from "../../protocol.ts";

/** A container runtime's client: the program, and which family's flags it takes. */
export type Runtime = { readonly program: string; readonly kind: "docker" | "podman" };

/** The label every container of one worker carries, so a starting worker finds what an earlier
 * one left. */
export const WORKER_LABEL = "corvi.worker";
/** The label naming the session a container was made for. */
export const SESSION_LABEL = "corvi.session";

const runtimeOf = (program: string): Runtime => ({
  program,
  kind: basename(program).includes("podman") ? "podman" : "docker",
});

const answers = (program: string, env: NodeJS.ProcessEnv): Promise<boolean> =>
  new Promise((resolve) => {
    // `info` asks the daemon (docker) or sets up the user's storage (podman): a client that is
    // installed and cannot run a container fails it, where `version` would still answer.
    execFile(program, ["info"], { timeout: 10_000, env, maxBuffer: 8 * 1024 * 1024 }, (error) =>
      resolve(error === null),
    );
  });

/** The runtime this worker can run containers with: the one `CORVI_CONTAINER_RUNTIME` names, else
 * the first of `docker` and `podman` that answers. None is a worker without the backend. */
export const detectRuntime = async (env: NodeJS.ProcessEnv): Promise<Runtime | undefined> => {
  const named = env.CORVI_CONTAINER_RUNTIME;
  const candidates = named !== undefined && named !== "" ? [named] : ["docker", "podman"];
  for (const program of candidates) if (await answers(program, env)) return runtimeOf(program);
  return undefined;
};

/** A worker's own label value: one per socket, so two Corvi instances on a machine never remove
 * each other's containers. */
export const workerLabelOf = (socketPath: string): string =>
  createHash("sha256").update(socketPath).digest("hex").slice(0, 12);

/** A container's name: the worker's, the session's and the incarnation's, in characters a runtime
 * takes. */
export const containerName = (workerLabel: string, sessionId: string, incarnation: number): string =>
  `corvi-${workerLabel}-${sessionId.replace(/[^a-zA-Z0-9_.-]/g, "-")}-${incarnation}`;

/** The tag an image built from a Containerfile gets: its content's, so an edited file is built
 * again and an unchanged one is not. */
export const imageTagOf = (containerfile: string): string =>
  `corvi-environment:${createHash("sha256").update(containerfile).digest("hex").slice(0, 16)}`;

const mountArgument = (mount: ContainerMount): string =>
  `${mount.source}:${mount.target}${mount.readOnly === true ? ":ro" : ""}`;

/** The variables a runtime's client reads for itself: where its configuration, its storage and its
 * daemon are, and how it reaches a registry. None of them is a place for a secret. */
const OF_THE_CLIENT =
  /^(HOME|PATH|USER|LOGNAME|TMPDIR|LANG|LC_.*|XDG_.*|DOCKER_.*|PODMAN_.*|CONTAINERS?_.*|BUILDAH_.*|REGISTRY_AUTH_FILE|DBUS_SESSION_BUS_ADDRESS|(HTTPS?|NO|ALL)_PROXY|(https?|no|all)_proxy)$/;

export type RunInput = {
  readonly runtime: Runtime;
  readonly name: string;
  readonly workerLabel: string;
  readonly sessionId: string;
  readonly image: string;
  readonly cwd: string;
  readonly command: readonly string[];
  readonly user: { readonly uid: number; readonly gid: number };
  readonly mounts: readonly ContainerMount[];
  readonly ports: readonly number[];
  /** The session's variables. One the runtime's client reads for itself (`HOME`, `PATH`,
   * `DOCKER_HOST`: `OF_THE_CLIENT`) is stated in the arguments when the worker has it too,
   * because the client must keep its own; any other is passed by name through the client's
   * environment, over the worker's own of that name, so its value is in no argument list. */
  readonly variables: Readonly<Record<string, string>>;
  readonly ownEnvironment: Readonly<Record<string, string>>;
};

/** `run`'s arguments, and the environment the runtime's client is started with. */
export const runArguments = (
  input: RunInput,
): { readonly args: string[]; readonly env: Record<string, string> } => {
  const env: Record<string, string> = { ...input.ownEnvironment };
  const variables: string[] = [];
  for (const [name, value] of Object.entries(input.variables)) {
    if (name in input.ownEnvironment && OF_THE_CLIENT.test(name)) variables.push("--env", `${name}=${value}`);
    else {
      env[name] = value;
      variables.push("--env", name);
    }
  }
  const args = [
    "run",
    "--rm",
    "--interactive",
    "--tty",
    // A process 1 that reaps and forwards signals, so the program's exit is the container's.
    "--init",
    "--name",
    input.name,
    "--label",
    `${WORKER_LABEL}=${input.workerLabel}`,
    "--label",
    `${SESSION_LABEL}=${input.sessionId}`,
    "--user",
    `${input.user.uid}:${input.user.gid}`,
    // Rootless podman maps the user to root inside unless told to keep the id.
    ...(input.runtime.kind === "podman" ? ["--userns=keep-id"] : []),
    "--workdir",
    input.cwd,
    ...input.mounts.flatMap((mount) => ["--volume", mountArgument(mount)]),
    // On the worker's loopback only: a declared port is for this machine, not its network.
    ...input.ports.flatMap((port) => ["--publish", `127.0.0.1:${port}:${port}`]),
    ...variables,
    input.image,
    ...input.command,
  ];
  return { args, env };
};

/** Build the image when the runtime does not have it, then become the run. Under the pty, so a
 * build's progress and its failure are in the terminal that asked for it. 125 is what a runtime
 * itself exits with when it could not start a container. `afresh` builds every step again, none
 * from the runtime's cache. */
const buildThenRun = (afresh: boolean): string =>
  'rt="$1"; tag="$2"; file="$3"; context="$4"; shift 4; ' +
  `"$rt" image inspect "$tag" >/dev/null 2>&1 || "$rt" build --tag "$tag" --file "$file" ${afresh ? "--no-cache " : ""}"$context" || exit 125; ` +
  'exec "$rt" "$@"';

export type Launch = {
  readonly file: string;
  readonly args: string[];
  readonly env: Record<string, string>;
};

/** What the pty runs for a container session. An image is run as it is; a Containerfile is built
 * first, in the context it names (its own directory when it names none), into an image named by
 * its content. What else the build reads is the opener's to put into that content (the server
 * ends a body that copies with its context's hash). `buildAfresh` says whether a build of a tag may
 * not use the runtime's cache. */
export const containerLaunch = async (
  input: Omit<RunInput, "image" | "mounts" | "ports"> & {
    readonly container: SessionContainer;
    readonly buildAfresh?: (tag: string) => Promise<boolean>;
  },
): Promise<Launch> => {
  const { container } = input;
  const run = (image: string): ReturnType<typeof runArguments> =>
    runArguments({ ...input, image, mounts: container.mounts, ports: container.ports ?? [] });
  if (container.image !== undefined) {
    const { args, env } = run(container.image);
    return { file: input.runtime.program, args, env };
  }
  if (container.containerfile === undefined)
    throw new Error("a container session names an image or a Containerfile");
  const file = container.containerfile;
  const content = await readFile(file, "utf8").catch(() => undefined);
  if (content === undefined) throw new Error(`cannot read the Containerfile ${file}`);
  const tag = imageTagOf(content);
  const { args, env } = run(tag);
  return {
    file: "/bin/sh",
    args: [
      "-c",
      buildThenRun((await input.buildAfresh?.(tag)) ?? false),
      "corvi-container",
      input.runtime.program,
      tag,
      file,
      container.context ?? dirname(file),
      ...args,
    ],
    env,
  };
};

const quiet = (runtime: Runtime, args: readonly string[], timeout = 20_000): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile(runtime.program, [...args], { timeout, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) =>
      resolve(error === null ? stdout : undefined),
    );
  });

/** Whether the runtime has this image. */
export const hasImage = (runtime: Runtime, tag: string): Promise<boolean> =>
  quiet(runtime, ["image", "inspect", tag]).then((found) => found !== undefined);

/** The repository a built image is tagged under. Podman writes it as `localhost/…`. */
const IMAGE_REPOSITORY = "corvi-environment";
const IMAGE_FORMAT = "{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}\t{{.ID}}";

/** An image's name as `imageTagOf` gives it, whatever registry prefix the runtime adds. */
const plainTag = (name: string): string => name.trim().replace(/^localhost\//, "");

/** An image ID as hex, whatever the runtime writes before it; empty for what is not one. */
const hexId = (text: string): string => {
  const id = text
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, "");
  return /^[0-9a-f]{12,}$/.test(id) ? id : "";
};

/** Whether two IDs name one image: a runtime writes a short one (12 characters) or the whole. */
const sameId = (a: string, b: string): boolean =>
  a !== "" && b !== "" && (a.startsWith(b) || b.startsWith(a));

/** The images a runtime's `images` answer lists that `imageTagOf` named, each once, with whether
 * a container of `ps --all` was made from it: named by its tag, or by its ID once a container's
 * image is no longer tagged so. Docker's and Podman's lines alike. */
export const parseEnvironmentImages = (images: string, containers: string): readonly EnvironmentImage[] => {
  const used = new Set(
    containers
      .split("\n")
      .map(plainTag)
      .filter((one) => one !== ""),
  );
  const seen = new Set<string>();
  const found: EnvironmentImage[] = [];
  for (const line of images.split("\n")) {
    const [name = "", size = "", created = "", id = ""] = line.split("\t");
    const tag = plainTag(name);
    // A dangling image's tag reads `<none>`: it has no name to remove it by.
    if (!tag.startsWith(`${IMAGE_REPOSITORY}:`) || tag.endsWith(":<none>") || seen.has(tag)) continue;
    seen.add(tag);
    const own = hexId(id);
    const inUse = used.has(tag) || [...used].some((one) => sameId(hexId(one), own));
    found.push({ tag, size: size.trim(), created: created.trim(), inUse });
  }
  return found;
};

/** A runtime command's output, or its failure with what it said: for a question whose "nothing"
 * must not be mistaken for a failure to answer. */
const answer = (runtime: Runtime, args: readonly string[], timeout = 20_000): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(runtime.program, [...args], { timeout, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) =>
      error === null
        ? resolve(stdout)
        : reject(new Error(`${runtime.program} ${args[0] ?? ""}: ${String(stderr).trim() || error.message}`)),
    );
  });

/** The images this runtime built for Containerfiles. Fails when it cannot say, both which images
 * there are and which a container uses: an image is never called unused for want of an answer. */
export const listEnvironmentImages = async (runtime: Runtime): Promise<readonly EnvironmentImage[]> => {
  const [images, containers] = await Promise.all([
    answer(runtime, ["images", "--format", IMAGE_FORMAT]),
    answer(runtime, ["ps", "--all", "--format", "{{.Image}}"]),
  ]);
  return parseEnvironmentImages(images, containers);
};

/** Remove these built images, one at a time: what the runtime refuses (an image a container still
 * uses) is that tag's reason. A tag that is not one of ours is refused here. */
export const removeEnvironmentImages = async (
  runtime: Runtime,
  tags: readonly string[],
): Promise<{
  readonly removed: readonly string[];
  readonly failed: readonly { tag: string; reason: string }[];
}> => {
  const removed: string[] = [];
  const failed: { tag: string; reason: string }[] = [];
  for (const tag of tags) {
    if (!tag.startsWith(`${IMAGE_REPOSITORY}:`)) {
      failed.push({ tag, reason: "not an image Corvi built" });
      continue;
    }
    const reason = await new Promise<string | undefined>((resolve) => {
      execFile(runtime.program, ["image", "rm", tag], { timeout: 60_000 }, (error, _stdout, stderr) =>
        resolve(error === null ? undefined : String(stderr).trim() || error.message),
      );
    });
    if (reason === undefined) removed.push(tag);
    else failed.push({ tag, reason });
  }
  return { removed, failed };
};

/** Remove a container, running or not. Never fails: one that is already gone is the wanted end. */
export const removeContainer = (runtime: Runtime, name: string): Promise<void> =>
  quiet(runtime, ["rm", "--force", name]).then(() => undefined);

/** Remove every container an earlier worker on this socket left: a session does not outlive its
 * worker, so none of them has anybody attached. */
export const removeWorkerContainers = async (runtime: Runtime, workerLabel: string): Promise<void> => {
  const listed = await quiet(runtime, [
    "ps",
    "--all",
    "--quiet",
    "--filter",
    `label=${WORKER_LABEL}=${workerLabel}`,
  ]);
  const ids = (listed ?? "").split("\n").filter((id) => id.trim() !== "");
  if (ids.length > 0) await quiet(runtime, ["rm", "--force", ...ids]);
};

/** The program in the foreground of a container's terminal, from every process's `/proc/<pid>/stat`
 * as read inside it: `pid (comm) state ppid pgrp session tty tpgid …`. The foreground group is the
 * terminal's (`tpgid`), and its leader names it, as `ps` does for a host session. */
export const foregroundOf = (stats: string): string | undefined => {
  const processes: { pid: number; name: string; group: number; foreground: number }[] = [];
  for (const line of stats.split("\n")) {
    // `comm` may hold spaces and parentheses: it ends at the last `)`.
    const open = line.indexOf("(");
    const close = line.lastIndexOf(")");
    if (open === -1 || close < open) continue;
    const pid = Number(line.slice(0, open).trim());
    const rest = line
      .slice(close + 1)
      .trim()
      .split(/\s+/);
    const group = Number(rest[2]);
    const terminal = Number(rest[4]);
    const foreground = Number(rest[5]);
    if (!Number.isInteger(pid) || !Number.isInteger(group) || terminal === 0 || !(foreground > 0)) continue;
    processes.push({ pid, name: line.slice(open + 1, close), group, foreground });
  }
  const group = processes[0]?.foreground;
  if (group === undefined) return undefined;
  const leader = processes.find((one) => one.pid === group) ?? processes.find((one) => one.group === group);
  return leader?.name;
};

/** Read a container's foreground program. Needs only a shell and `cat` in the image; an image
 * without them, or a container that is gone, has no answer. */
export const readForeground = async (runtime: Runtime, name: string): Promise<string | undefined> => {
  const stats = await quiet(runtime, ["exec", name, "sh", "-c", "cat /proc/[0-9]*/stat 2>/dev/null"], 3000);
  return stats === undefined ? undefined : foregroundOf(stats);
};
