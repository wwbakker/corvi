/** The settings: the file they are, what a save does to it, and an edit made by hand. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { pairDevice } from "../src/machines.ts";
import { suite } from "../src/suite.ts";

const MASK = "********";
const corvi = suite("suite-settings", { config: { planTemplate: "# At the start" } });
const { api } = corvi;

/* eslint-disable @typescript-eslint/no-explicit-any */
const view = async (): Promise<any> => (await api.get("/api/settings")).body;
const effective = async (): Promise<any> => (await view()).effective;
const onDisk = (): Promise<any> => corvi.json("config.json");
const secrets = (): Promise<any> => corvi.json("secrets.json");
/* eslint-enable @typescript-eslint/no-explicit-any */
const save = (settings: object): Promise<Answer> => api.put("/api/settings", settings);
const remote = (more: object = {}): object => ({
  url: "http://127.0.0.1:9",
  workspace: "theirs",
  ...more,
});

test("the page reads the file, what is in effect, and what the environment decides", async () => {
  const settings = await view();
  expect(settings.path).toBe(join(corvi.root(), "config.json"));
  expect(settings.file.planTemplate).toBe("# At the start");
  expect(settings.effective).toMatchObject({
    planTemplate: "# At the start",
    changesRoot: join(corvi.root(), "changes"),
    remoteAccess: { enabled: false, port: 4110 },
    devices: [],
    workspaces: [{ id: "default", name: "Default workspace" }],
  });
  expect(settings.file.remoteAccess).toBeUndefined();
  expect(settings.remoteAccessStatus).toEqual({ enabled: false, listening: false });
  // The suite's own environment names where changes are, so the page shows that as locked.
  expect(settings.overridden.changesRoot).toBe("CORVI_ROOT");
  expect(settings.extensions.map((one: { name: string }) => one.name)).toEqual(
    expect.arrayContaining(["github", "jira"]),
  );
});

test("a save is in the file and in effect at once, and clears what it does not name", async () => {
  const repositories = join(corvi.root(), "repositories");
  await corvi.write("repositories/one/file", "");
  const saved = await save({
    repositoriesDirectory: repositories,
    notificationSound: false,
    env: { A: "b" },
  });
  expect(saved.status).toBe(200);
  expect(saved.body.effective).toMatchObject({
    repositoriesDirectory: repositories,
    notificationSound: false,
  });
  expect(await onDisk()).toMatchObject({ repositoriesDirectory: repositories, notificationSound: false });
  expect((await onDisk()).planTemplate).toBeUndefined();
  expect((await api.get("/api/repos")).body.path).toBe(repositories);

  expect((await save({ notificationSound: true, repositoriesDirectory: "", env: {} })).status).toBe(200);
  const file = await onDisk();
  expect(file.notificationSound).toBe(true);
  for (const key of ["repositoriesDirectory", "env"]) expect(file).not.toHaveProperty(key);
  // Read by people too: indented, and with an end to its last line.
  expect(await corvi.file("config.json")).toBe(`${JSON.stringify(file, null, 2)}\n`);
});

test("a save keeps what Corvi does not know, and its own bookkeeping", async () => {
  const { id } = await pairDevice(api, "Phone");
  const before = await onDisk();
  expect(before.migrations.length).toBeGreaterThan(0);
  const later = { deep: [1, { two: null }] };
  await corvi.write("config.json", { ...before, laterVersion: later, constructor: "a word like any" });
  await until(async () => (await effective()).laterVersion, later);

  const saved = await save({
    notificationSound: false,
    migrations: [],
    devices: [{ id: "forged", name: "Forged", tokenHash: "00", createdAt: "2026-01-01T00:00:00.000Z" }],
  });
  expect(saved.status).toBe(200);
  const after = await onDisk();
  expect(after).toMatchObject({ laterVersion: later, constructor: "a word like any" });
  expect(after.devices).toEqual(before.devices);
  expect(after.migrations).toEqual(before.migrations);
  expect((await api.get("/api/devices")).body.devices.map((device: { id: string }) => device.id)).toEqual([
    id,
  ]);
});

test("the file is its owner's alone, and the one before it is kept", async () => {
  const path = join(corvi.root(), "config.json");
  await chmod(path, 0o644);
  const before = await readFile(path, "utf8");
  expect((await save({ planTemplate: "# Next" })).status).toBe(200);
  expect(await readFile(`${path}.bak`, "utf8")).toBe(before);
  for (const file of [path, `${path}.bak`]) expect((await stat(file)).mode & 0o777).toBe(0o600);
});

test("settings that cannot be are refused, and nothing is written", async () => {
  const before = await corvi.file("config.json");
  const wrong: unknown[] = [
    { changesRoot: "not/absolute" },
    { env: { "NOT-A-NAME": "x" } },
    { worktreeCopy: ["a/path"] },
    { extensions: ["no-such-extension"] },
    { extensions: ["github", "github"] },
    { orchestratorMaxActive: 0 },
    { notificationSound: "yes" },
    { remoteAccess: { enabled: true, port: 0 } },
    { remoteAccess: { enabled: true, port: 70_000 } },
    { workspaces: [{ id: "two words", name: "Two" }] },
    { workspaces: [{ id: "one", name: "" }] },
    {
      workspaces: [
        { id: "one", name: "One" },
        { id: "one", name: "Again" },
      ],
    },
    { workspaces: [{ id: "one", name: "One", settings: { archiveRoot: "relative" } }] },
    { workspaces: [{ id: "far", name: "Far", remote: remote({ url: "file:///etc/passwd" }) }] },
    { workspaces: [{ id: "far", name: "Far", remote: remote({ workspace: "../x" }) }] },
    { workspaces: [{ id: "far", name: "Far", remote: null }] },
    { workspaces: [{ id: "far", name: "Far", remote: remote(), settings: {} }] },
    [],
    "text",
  ];
  for (const settings of wrong) {
    const refused = await api.put("/api/settings", JSON.stringify(settings));
    expect([settings, refused.status]).toEqual([settings, 400]);
    expect(refused.body.error).toBeString();
  }
  expect((await api.put("/api/settings", "{")).status).toBe(400);
  expect(await corvi.file("config.json")).toBe(before);
});

test("a workspace has settings of its own over the others, and the first is where the rest belongs", async () => {
  const [one, two] = ["one", "two"].map((name) => join(corvi.root(), name));
  await corvi.write("one/x", "");
  await corvi.write("two/x", "");
  const saved = await save({
    repositoriesDirectory: one,
    workspaces: [
      { id: "home", name: "Home" },
      { id: "client", name: "Client", settings: { repositoriesDirectory: two } },
    ],
  });
  expect(saved.status).toBe(200);
  const opened = async (query: string): Promise<string> => (await api.get(`/api/repos${query}`)).body.path;
  expect(await opened("?workspace=client")).toBe(two!);
  expect(await opened("?workspace=home")).toBe(one!);
  expect(await opened("")).toBe(one!);
  const { workspaces, platform } = (await api.get("/api/workspaces")).body;
  expect(workspaces.map((workspace: { id: string }) => workspace.id)).toEqual(["home", "client"]);
  expect(platform).toBe(
    process.platform === "darwin" ? "mac" : process.platform === "linux" ? "linux" : "other",
  );

  // A save that does not name them leaves them; an empty list is how they go.
  expect((await save({ notificationSound: true })).body.file.workspaces).toHaveLength(2);
  expect((await save({ workspaces: [] })).body.effective.workspaces).toEqual([
    { id: "default", name: "Default workspace" },
  ]);
});

test("a secret of an extension is never shown, and sent back as it was shown it stays", async () => {
  const { extensions } = await view();
  type Declared = { name: string; settings?: { key: string; secret?: boolean }[] };
  const [extension, key] = (extensions as Declared[]).flatMap(({ name, settings = [] }) =>
    settings.filter(({ secret }) => secret).map((field) => [name, field.key]),
  )[0]!;
  const bag = (value: string): object => ({ [extension!]: { [key!]: value } });
  const both = (value: string): object => ({
    extensionSettings: bag(value),
    workspaces: [{ id: "home", name: "Home", settings: { extensionSettings: bag(value) } }],
  });
  const saved = await save(both("s3cret"));
  expect(saved.status).toBe(200);
  for (const text of [
    saved.text,
    (await api.get("/api/settings")).text,
    (await api.get("/api/workspaces")).text,
  ])
    expect(text).not.toContain("s3cret");
  expect(saved.body.file).toMatchObject(both(MASK));

  const kept = (value: string): object => ({
    extensionSettings: bag(value),
    workspaces: { home: { extensionSettings: bag(value) } },
  });
  expect((await save(saved.body.file)).status).toBe(200);
  expect(await secrets()).toEqual(kept("s3cret"));
  expect((await save(both("another"))).status).toBe(200);
  expect(await secrets()).toEqual(kept("another"));
  expect((await stat(join(corvi.root(), "secrets.json"))).mode & 0o777).toBe(0o600);
  for (const file of ["config.json", "config.json.bak"])
    expect(await corvi.file(file)).not.toMatch(/s3cret|another/);
  expect((await save({ workspaces: [] })).status).toBe(200);
  expect(existsSync(join(corvi.root(), "secrets.json"))).toBe(false);
  // A mask for a secret there is none of is no secret.
  await save({ extensionSettings: bag(MASK) });
  expect(await corvi.file("config.json")).not.toContain(MASK);
});

test("another machine's token is never shown, and stays with the address it is for", async () => {
  const token = "their-token";
  const saveRemote = async (more: object): Promise<unknown> => {
    const saved = await save({ workspaces: [{ id: "far", name: "Far", remote: remote(more) }] });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(token);
    expect((await api.get("/api/workspaces")).text).not.toContain(token);
    expect((await onDisk()).workspaces[0].remote).not.toHaveProperty("token");
    return existsSync(join(corvi.root(), "secrets.json"))
      ? (await secrets()).workspaces.far.remote.token
      : undefined;
  };
  expect(await saveRemote({ token })).toBe(token);
  expect((await view()).file.workspaces[0].remote).toEqual(remote({ token: MASK }));
  expect(await saveRemote({ token: MASK })).toBe(token);
  expect(await saveRemote({})).toBe(token);
  // Not to another server, nor to another workspace there.
  expect(await saveRemote({ token: MASK, url: "http://127.0.0.1:10" })).toBeUndefined();
  expect(await saveRemote({ token })).toBe(token);
  expect(await saveRemote({ token: MASK, workspace: "other" })).toBeUndefined();
  expect(await saveRemote({ token })).toBe(token);
  expect(await saveRemote({ token: "" })).toBeUndefined();
  await save({ workspaces: [] });
});

test("a secret can be typed into either file, and one in the config file moves at the next save", async () => {
  const masked = async (): Promise<unknown> => (await view()).file.extensionSettings?.jira?.token;
  await corvi.write("secrets.json", { extensionSettings: { jira: { token: "by-hand" } } });
  await until(async () => (await effective()).extensionSettings?.jira?.token, MASK);
  expect(await masked()).toBe(MASK);

  await corvi.write("config.json", { ...(await onDisk()), extensionSettings: { jira: { token: "typed" } } });
  await waitFor("the server to tell of it", () =>
    Promise.resolve(corvi.server().output().includes("has a secret in it")),
  );
  expect(corvi.server().output()).not.toContain("typed");
  const { file } = await view();
  expect((await save(file)).status).toBe(200);
  expect(await secrets()).toEqual({ extensionSettings: { jira: { token: "typed" } } });
  for (const name of ["config.json", "config.json.bak"])
    expect(await corvi.file(name)).not.toContain("typed");

  // Nothing is written over secrets that do not read, and what runs keeps those it had.
  const said = corvi.server().output().length;
  await corvi.write("secrets.json", "{ half");
  await waitFor("the server to look at the broken file", () =>
    Promise.resolve(corvi.server().output().slice(said).includes("secrets.json")),
  );
  expect((await effective()).extensionSettings.jira.token).toBe(MASK);
  const before = await corvi.file("config.json");
  const refused = await api.put("/api/settings", JSON.stringify({ planTemplate: "# Lost" }));
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain("secrets.json");
  expect(await corvi.file("secrets.json")).toBe("{ half");
  expect(await corvi.file("config.json")).toBe(before);
  await rm(join(corvi.root(), "secrets.json"));
  expect((await save({ workspaces: [] })).status).toBe(200);
});

test("an edit by hand is applied without a restart; a file that does not read changes nothing", async () => {
  expect((await save({ planTemplate: "# Saved" })).status).toBe(200);
  const file = await onDisk();
  const applied = async (): Promise<string> => (await effective()).planTemplate;
  await corvi.write("config.json", { ...file, planTemplate: "# By hand" });
  await until(applied, "# By hand");

  const said = corvi.server().output().length;
  await corvi.write("config.json", '{ "planTemplate": "# Half');
  await waitFor("the server to look at the broken file", () =>
    Promise.resolve(corvi.server().output().slice(said).includes("config.json")),
  );
  expect(await applied()).toBe("# By hand");
  expect(await corvi.file("config.json")).toBe('{ "planTemplate": "# Half');

  await corvi.write("config.json", { ...file, planTemplate: "# Whole again" });
  await until(applied, "# Whole again");
});

test("one part of the file that is wrong does not cost the rest", async () => {
  const file = await onDisk();
  await corvi.write("config.json", {
    ...file,
    planTemplate: "# Rest",
    remoteAccess: { enabled: true, port: "many" },
    devices: ["none", { id: "half" }, ...(file.devices as object[])],
    workspaces: [
      "none",
      { id: "nameless" },
      { id: "good", name: "Good", settings: { repositoriesDirectory: "relative" } },
      { id: "odd", name: "Odd", remote: { url: 1 } },
    ],
  });
  await until(async () => (await effective()).planTemplate, "# Rest");
  const now = await effective();
  expect(now.remoteAccess).toEqual({ enabled: false, port: 4110 });
  expect(now.devices).toHaveLength((file.devices as object[]).length);
  expect(now.workspaces).toEqual([
    { id: "good", name: "Good", settings: {} },
    { id: "odd", name: "Odd" },
  ]);
});

test("saves at the same moment are done one after another, and none takes a device back", async () => {
  await save({ workspaces: [] });
  const { id } = await pairDevice(api, "Revoked meanwhile");
  const page = (await view()).file;
  const answers = await Promise.all([
    save({ ...page, planTemplate: "# A" }),
    api.delete(`/api/devices/${id}`),
    save({ ...page, planTemplate: "# B" }),
    // Revoking takes back the codes there are, also one that was given a moment ago: then it takes another.
    pairDevice(api, "Paired meanwhile").catch(() => pairDevice(api, "Paired meanwhile")),
    save({ ...page, planTemplate: "# C" }),
  ]);
  for (const answer of answers) if ("status" in answer) expect(answer.status).toBe(200);
  const file = await onDisk();
  expect(["# A", "# B", "# C"]).toContain(file.planTemplate);
  const devices = file.devices as { id: string; name: string; revokedAt?: string }[];
  expect(devices.find((device) => device.id === id)?.revokedAt).toBeString();
  expect(devices.map(({ name }) => name)).toContain("Paired meanwhile");
});
