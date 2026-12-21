import { expect, test } from "bun:test";

import {
  choiceReference,
  mergeContainerProfileFiles,
  namesOf,
  parseContainerProfileFile,
  resolveContainerProfile,
  type ContainerProfileFileInput,
} from "../src/containerProfiles.ts";

/** A container profile file: what it says, what is wrong with it, and which one a target names. */

const file = (fields: string, body = ""): string => `---\n${fields}\n---\n${body}`;

const reasons = (
  text: string,
  source: ContainerProfileFileInput["source"] = "workspace",
): readonly string[] => {
  const parsed = parseContainerProfileFile(text, source);
  return "reasons" in parsed ? parsed.reasons : [];
};

test("a profile is an image or a Containerfile, with what its containers get", () => {
  expect(
    parseContainerProfileFile(
      file(
        "label: Node with Bun\nports: [3000]\nenv: [NPM_TOKEN]\nmounts:\n  - { source: ~/.npmrc, readOnly: true }",
        "FROM node:24-bookworm\nRUN npm install -g bun\n",
      ),
      "workspace",
    ),
  ).toEqual({
    profile: {
      label: "Node with Bun",
      enabled: true,
      from: { containerfile: "FROM node:24-bookworm\nRUN npm install -g bun" },
      ports: [3000],
      mounts: [{ source: "~/.npmrc", readOnly: true }],
      env: ["NPM_TOKEN"],
    },
  });
  expect(parseContainerProfileFile(file("label: Rust\nimage: rust:1\nenabled: false"), "repository")).toEqual(
    {
      profile: { label: "Rust", enabled: false, from: { image: "rust:1" }, ports: [], mounts: [], env: [] },
    },
  );
});

test("each field that cannot be read is a reason, by name", () => {
  expect(reasons("FROM node:24")).toEqual(["missing or unparseable YAML frontmatter"]);
  expect(reasons("---\n- a\n---\nFROM node:24")).toEqual(["missing or unparseable YAML frontmatter"]);
  expect(reasons(file("image: node:24"))).toEqual(["label: required, a string"]);
  expect(reasons(file("label: x"))).toEqual(["image: required when the body has no Containerfile"]);
  expect(reasons(file("label: x\nimage: node:24", "FROM node:24"))).toEqual([
    "image: names an image, and the body is a Containerfile: it is one or the other",
  ]);
  expect(reasons(file('label: x\nimage: " "'))).toEqual(["image: the name of an image, e.g. node:24"]);
  expect(
    reasons(
      file(
        'label: x\nimage: a\nports: [0, 3000]\nenv: ["NOT A NAME"]\nenabled: "no"\nmounts: [{ source: cache }, { source: /a, target: inside }]',
      ),
    ),
  ).toEqual([
    "enabled: a boolean",
    "ports: a list of port numbers, 1 to 65535",
    "mounts: each source is an absolute path, or one under ~/",
    "mounts: the target of /a is an absolute path",
    "env: a list of variable names; their values are set in Settings › Workers",
  ]);
});

test("a repository's profile cannot mount anything of the machine", () => {
  expect(reasons(file("label: x\nimage: a\nmounts: [{ source: /home }]"), "repository")).toEqual([
    "mounts: a repository's container profile cannot mount anything of the machine",
  ]);
  expect(reasons(file("label: x\nimage: a\nmounts: [{ source: /home }]"), "workspace")).toEqual([]);
});

const input = (
  id: string,
  source: ContainerProfileFileInput["source"],
  text: string,
  origin?: string,
): ContainerProfileFileInput => ({ id, source, text, ...(origin === undefined ? {} : { origin }) });

const BUILTIN = input("default", "builtin", file("label: Corvi's own", "FROM node:24-bookworm-slim"));

test("a workspace's default hides the built-in; a repository's cannot take its name", () => {
  const discovery = mergeContainerProfileFiles([
    BUILTIN,
    input("default", "workspace", file("label: Ours", "FROM debian")),
    input("containers/default", "repository", file("label: Theirs", "FROM alpine"), "api"),
    input("node", "repository", file("label: Node", "FROM node:24"), "api"),
  ]);
  const named = resolveContainerProfile(discovery, "default");
  expect("entry" in named && named.entry.key).toBe("workspace:default");
  // The shipped one is still there by its key.
  const shipped = resolveContainerProfile(discovery, "builtin:default");
  expect("entry" in shipped && shipped.entry.value.label).toBe("Corvi's own");
  expect(discovery.skipped.map((one) => [one.key, one.reasons])).toEqual([
    [
      "repository:api:containers/default",
      [
        `"default" is a built-in container profile's name, which a repository's file cannot take: give it another`,
      ],
    ],
  ]);
  const node = resolveContainerProfile(discovery, "node");
  expect("entry" in node && node.entry.key).toBe("repository:api:node");
});

test("a reference no usable file answers says why: none, several, turned off, or broken", () => {
  const discovery = mergeContainerProfileFiles([
    BUILTIN,
    input("node", "repository", file("label: Node", "FROM node:24"), "api"),
    input("node", "repository", file("label: Node", "FROM node:22"), "web"),
    input("rust", "workspace", file("label: Rust\nimage: rust:1\nenabled: false")),
    input("go", "workspace", file("label: Go")),
  ]);
  expect(resolveContainerProfile(discovery, "python")).toEqual({ problem: 'no container profile "python"' });
  expect(resolveContainerProfile(discovery, "node")).toEqual({
    problem:
      '"node" names several container profile files — use one of repository:api:node, repository:web:node',
  });
  expect(resolveContainerProfile(discovery, "rust")).toEqual({
    problem: "the container profile workspace:rust is turned off (enabled: false)",
  });
  expect(resolveContainerProfile(discovery, "go")).toEqual({
    problem:
      "the container profile workspace:go cannot be used: image: required when the body has no Containerfile",
  });
  const pinned = resolveContainerProfile(discovery, "repository:web:node");
  expect("entry" in pinned && pinned.entry.file.origin).toBe("web");
});

test("a picker stores a bare name while it names that file alone, else its key", () => {
  const discovery = mergeContainerProfileFiles([
    BUILTIN,
    input("envs/node", "workspace", file("label: Node", "FROM node:24")),
    input("rust", "repository", file("label: Rust", "FROM rust"), "api"),
    input("rust", "repository", file("label: Rust", "FROM rust"), "web"),
  ]);
  expect(discovery.entries.map((entry) => choiceReference(discovery, entry))).toEqual([
    "default",
    "node",
    "repository:api:rust",
    "repository:web:rust",
  ]);
});

test("each file is offered with every reference that names it: unique, shadowed and ambiguous", () => {
  const discovery = mergeContainerProfileFiles([
    BUILTIN,
    // The workspace's `default` answers the bare name: the built-in is named by its key alone.
    input("envs/default", "workspace", file("label: Ours", "FROM debian")),
    input("envs/node", "workspace", file("label: Node", "FROM node:24")),
    input("rust", "repository", file("label: Rust", "FROM rust"), "api"),
    input("rust", "repository", file("label: Rust", "FROM rust"), "web"),
  ]);
  const names = Object.fromEntries(discovery.entries.map((entry) => [entry.key, namesOf(discovery, entry)]));
  expect(names).toEqual({
    "builtin:default": ["builtin:default"],
    "workspace:envs/default": ["default", "envs/default", "workspace:default", "workspace:envs/default"],
    "workspace:envs/node": ["node", "envs/node", "workspace:node", "workspace:envs/node"],
    "repository:api:rust": ["repository:api:rust"],
    "repository:web:rust": ["repository:web:rust"],
  });
});
