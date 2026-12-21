import { expect, test } from "bun:test";

import { mountLine, mountOf, portsOf, sourceOf, withSource } from "../src/settings/containerProfiles.ts";

test("a mount is one line, and the line reads back as the mount", () => {
  const mounts = [
    { source: "~/.cache/npm" },
    { source: "~/.cache/npm", target: "/cache" },
    { source: "~/.gitconfig", readOnly: true },
    { source: "/srv/data", target: "/data", readOnly: true },
  ];
  expect(mounts.map(mountLine)).toEqual([
    "~/.cache/npm",
    "~/.cache/npm:/cache",
    "~/.gitconfig:ro",
    "/srv/data:/data:ro",
  ]);
  expect(mounts.map(mountLine).map(mountOf)).toEqual(mounts);
  // A line still being typed loses nothing.
  expect(mountOf("")).toEqual({ source: "" });
  expect(mountOf("/a:")).toEqual({ source: "/a", target: "" });
});

test("ports are the whole numbers in range", () => {
  expect(portsOf(["3000", " 8080 ", "", "x", "0", "70000", "1.5"])).toEqual([3000, 8080]);
});

test("a profile is made from Corvi's own Containerfile, an image or a Containerfile, one of them", () => {
  expect(sourceOf({})).toBe("corvi");
  expect(sourceOf({ image: "node:24" })).toBe("image");
  expect(sourceOf({ containerfile: "/c/Containerfile" })).toBe("containerfile");
  const profile = { image: "node:24", ports: [3000] };
  expect(withSource(profile, "containerfile", "/c/Containerfile")).toEqual({
    containerfile: "/c/Containerfile",
    ports: [3000],
  });
  expect(withSource(profile, "corvi", "")).toEqual({ ports: [3000] });
  expect(withSource({ containerfile: "/c" }, "image", "node:22")).toEqual({ image: "node:22" });
});
