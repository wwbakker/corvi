/**
 * Builds the Corvi Android app, without Gradle.
 *
 *   bun apps/android/src/build.ts              # the APK, in apps/android/out
 *   bun apps/android/src/build.ts --install    # and put it on the connected device, and open it
 *   bun apps/android/src/build.ts --install --serial emulator-5554
 *   bun apps/android/src/build.ts --debug      # one that also reaches a server on the emulator's computer
 *
 * The server runs it too, so that what the SDK is and where stays in this file:
 *
 *   --offer <dir>   put the app and `offer.json` in that directory, for phones to update from. An app of
 *                   the same sources that is there already is not built again.
 *   --install --built <apk> --serial <serial>   install that one, without a build
 *   --check         whether this computer can build it: silent, or the first thing that is missing
 *   --phones        the connected phones, as JSON
 *
 * It needs a JDK, `zip`, and the Android SDK with the parts in `SDK` below. The Blood compiler, which
 * `@corvi/blood` finds or downloads, makes the native library; javac, d8, aapt2, zipalign and
 * apksigner do the rest. Blood's own Android host files are taken from the package `package.lock`
 * pins, so they always match the Blood code compiled against them.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

import { bloodRefusal, installSettings, runBlood } from "@corvi/blood/node/blood";
import { idOf, inputsOf, PARTS } from "./inputs.ts";
import { phonesOf, refusalOf } from "./phones.ts";

const SDK = { platform: "android-37.2", buildTools: "37.0.0", ndk: "30.0.16248370" } as const;
/** The lowest Android the app runs on; `AndroidManifest.xml` says the same. */
const MIN_API = "28";

/** The terminal's font: no font of Android has the icons that prompts and agents print, and some of
 * their marks (⏺, ⏸) it draws as emoji. This one has them, and is narrow, which leaves a phone more
 * columns. */
const FONT = {
  source: "https://raw.githubusercontent.com/ryanoasis/nerd-fonts/v3.5.1/patched-fonts/IosevkaTerm",
  files: [
    {
      name: "IosevkaTermNerdFontMono-Regular.ttf",
      as: "terminal.ttf",
      sha256: "a1cd7f03639dd9b8c8ba94d1a17fe3785623ed81f2ddf22f08d72f4f79e18c8c",
    },
    {
      name: "LICENSE.md",
      as: "terminal-LICENSE.md",
      sha256: "7484961b97b41985d54c21700e53f7142a7007d72401acbd32c0b9c6a5a0b558",
    },
    {
      name: "README.md",
      as: "terminal-README.md",
      sha256: "3aa78f413510d4646b049ceedde57b71fa637b9aeee0f8215edc2a336b6a962c",
    },
  ],
} as const;

/** OkHttp and what it needs, from Maven Central. It has to be the OkHttp for Android: the one for Java compiles too, but
 * does not ask Android whether traffic without TLS is allowed, and so ignores `res/xml/network.xml`. */
const JARS = [
  {
    path: "com/squareup/okhttp3/okhttp-android/5.5.1/okhttp-android-5.5.1.aar",
    sha256: "ce00fd7751cf7e4f28ba73a0287b3cc0c62b8b83f038e428592eeef189513ee1",
  },
  {
    path: "com/squareup/okio/okio-jvm/3.19.0/okio-jvm-3.19.0.jar",
    sha256: "66035b05da4b8f6b60840bd0abaedc2b317ffa456d89312bec3382b1501adbda",
  },
  {
    path: "org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.jar",
    sha256: "6163cdd7e635d01bf9f0329f9b4e7f67bb46454497c235e82d129fee470183a7",
  },
] as const;

const root = resolve(import.meta.dir, "..");
/** The Blood workspace, with the package that has the shapes of the API. */
const workspace = resolve(root, "..");
const out = join(root, "out");
const nativePackage = join(root, "app");

const androidHome = (): string => {
  const candidates = [
    process.env["ANDROID_HOME"],
    "/opt/android-sdk",
    join(homedir(), "Android", "Sdk"),
    join(homedir(), "Library", "Android", "sdk"),
  ];
  const found = candidates.find((path) => path !== undefined && existsSync(join(path, "platforms")));
  if (found === undefined) throw new Error("no Android SDK found; set ANDROID_HOME");
  for (const part of [`platforms/${SDK.platform}`, `build-tools/${SDK.buildTools}`, `ndk/${SDK.ndk}`])
    if (!existsSync(join(found, part))) throw new Error(`the Android SDK in ${found} has no ${part}`);
  return found;
};

const environment: Record<string, string | undefined> = { ...process.env };

const checkTools = (): void => {
  for (const [tool, from] of [
    ["javac", "a JDK"],
    ["jar", "a JDK"],
    ["keytool", "a JDK"],
    ["zip", "zip"],
  ] as const)
    if (Bun.which(tool) === null) throw new Error(`${from} is not installed: no ${tool}`);
  const refusal = bloodRefusal();
  if (refusal !== undefined) throw new Error(refusal);
};

/** Say what went wrong and stop: where in this script says nothing to who runs it. */
const stop = (failure: unknown): never => {
  console.error(failure instanceof Error ? failure.message : String(failure));
  process.exit(1);
};

const findTools = (): string => {
  try {
    checkTools();
    return androidHome();
  } catch (missing) {
    return stop(missing);
  }
};

const sdk = findTools();
environment["ANDROID_NDK_HOME"] = join(sdk, "ndk", SDK.ndk);
const buildTool = (name: string): string => join(sdk, "build-tools", SDK.buildTools, name);
const androidJar = join(sdk, "platforms", SDK.platform, "android.jar");

/** Run a command and answer with its output; a failure throws, quoting what it said. */
const run = async (command: readonly string[], cwd: string = root): Promise<string> => {
  const child = Bun.spawn([...command], { cwd, env: environment, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${command.join(" ")} failed (${code}):\n${stdout}${stderr}`);
  return stdout;
};

const blood = (args: readonly string[], cwd: string): Promise<void> =>
  runBlood(args, { cwd, env: environment, quiet: true });

/** Where Blood keeps the exact contents `package.lock` pins for one of its packages. */
const lockedPackage = async (name: string): Promise<string> => {
  const lock = await readFile(join(workspace, "package.lock"), "utf8");
  const entry = lock.split("LockedDep {").find((text) => text.includes(`name: "${name}"`));
  const hash = entry === undefined ? undefined : /hash: "blake3:([0-9a-f]+)"/.exec(entry)?.[1];
  if (hash === undefined) throw new Error(`package.lock pins no ${name}`);
  const cache =
    environment["BLOOD_CACHE_DIR"] ??
    join(environment["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"), "blood");
  const directory = join(cache, "v1", "pkgs", hash);
  if (!existsSync(directory)) throw new Error(`${name} is not in Blood's cache: ${directory}`);
  return directory;
};

/** Put Blood's Android host next to the app's own C, where the includes in it expect it. */
const placeHost = async (): Promise<string> => {
  await blood(["pkg", "fetch"], workspace);
  const [ui, android] = await Promise.all([lockedPackage("ui"), lockedPackage("ui.android")]);
  const [hostDirectory, macDirectory] = [join(nativePackage, "android"), join(nativePackage, "mac")];
  const headers = ["ui_host_abi.h", "ui_host_abi_gen.h", "ui_clips.h", "ui_icons.h", "ui_ime.h"];
  // Removed rather than overwritten: the cache's files are read-only, and so are their copies.
  for (const placed of [hostDirectory, macDirectory, ...headers.map((name) => join(nativePackage, name))])
    await rm(placed, { recursive: true, force: true });
  await cp(join(android, "host"), join(hostDirectory, "host"), { recursive: true });
  await cp(join(android, "AndroidApp.h"), join(hostDirectory, "AndroidApp.h"));
  await mkdir(macDirectory);
  await cp(join(ui, "mac", "ui_types.h"), join(macDirectory, "ui_types.h"));
  for (const header of headers) await cp(join(ui, header), join(nativePackage, header));
  return join(android, "java");
};

const compileNative = async (): Promise<void> => {
  const libraries = join(out, "apk", "lib", "arm64-v8a");
  await mkdir(libraries, { recursive: true });
  const library = join(libraries, "libcorvi.so");
  await blood(
    ["build", "corvi_android", "--emit", "cdylib", "--target", "android-arm64", "-o", library],
    nativePackage,
  );
};

/** A file from the network, downloaded once and checked against its pinned contents on every build. */
const pinned = async (url: string, sha256: string): Promise<string> => {
  const file = join(out, "downloads", `${sha256.slice(0, 12)}-${basename(url)}`);
  const known = existsSync(file);
  const contents = known ? await readFile(file) : await download(url);
  const actual = createHash("sha256").update(contents).digest("hex");
  if (actual !== sha256) throw new Error(`${url} is not the pinned file: sha256 ${actual}`);
  if (!known) {
    await mkdir(join(out, "downloads"), { recursive: true });
    await writeFile(file, contents);
  }
  return file;
};

const download = async (url: string): Promise<Uint8Array> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`downloading ${url} failed: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** The classes in a library for Android. What else is in it is left out: OkHttp has a list there that only cookies need,
 * and a provider that finds that list. */
const classesOf = async (library: string): Promise<string> => {
  const directory = join(out, "libraries", basename(library, ".aar"));
  await mkdir(directory, { recursive: true });
  await run(["jar", "--extract", "--file", library, "classes.jar"], directory);
  return join(directory, "classes.jar");
};

const fetchJars = (): Promise<readonly string[]> =>
  Promise.all(
    JARS.map(async ({ path, sha256 }) => {
      const file = await pinned(`https://repo1.maven.org/maven2/${path}`, sha256);
      return file.endsWith(".aar") ? classesOf(file) : file;
    }),
  );

/** Put the terminal's font and its licence among the app's assets. */
const placeFont = async (): Promise<void> => {
  const fonts = join(out, "apk", "assets", "fonts");
  await mkdir(fonts, { recursive: true });
  await Promise.all(
    FONT.files.map(async ({ name, as, sha256 }) =>
      copyFile(await pinned(`${FONT.source}/${name}`, sha256), join(fonts, as)),
    ),
  );
};

const filesUnder = async (directory: string, extension: string): Promise<readonly string[]> =>
  (await readdir(directory, { recursive: true }))
    .filter((name) => name.endsWith(extension))
    .map((name) => join(directory, name));

/** What is built: its id is its version's name, where the installed app reads it. */
type Build = { readonly id: string; readonly debug: boolean };

/** The manifest of this build. Since Android 17 an app has to ask for what is on the network it is in, and only a debug
 * build goes there: to the computer that runs the emulator. Of a VPN only the phone's own addresses count as that network, and
 * Tailscale gives it one alone, so what is reached through it needs no permission. */
const manifestOf = async (debug: boolean): Promise<string> => {
  const manifest = join(root, "AndroidManifest.xml");
  if (!debug) return manifest;
  const extended = join(out, "AndroidManifest.xml");
  const permission = '<uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />';
  const text = await readFile(manifest, "utf8");
  await writeFile(extended, text.replace("</manifest>", `  ${permission}\n</manifest>`));
  return extended;
};

/** Compile the resources and link them with the manifest into `out/base.apk` and `R.java`. */
const linkResources = async ({ id, debug }: Build): Promise<void> => {
  const compiled = join(out, "res");
  await mkdir(compiled, { recursive: true });
  const sets = debug ? ["res", "res-debug"] : ["res"];
  for (const set of sets)
    await run([buildTool("aapt2"), "compile", "--dir", join(root, set), "-o", join(compiled, `${set}.zip`)]);
  await run([
    buildTool("aapt2"),
    "link",
    ...["-I", androidJar],
    ...["--manifest", await manifestOf(debug)],
    ...["--java", join(out, "gen")],
    // One code for every build: Android refuses a lower one, and an older branch must install too.
    ...["--version-code", "1", "--version-name", id],
    ...(debug ? ["--debug-mode"] : []),
    ...["-o", join(out, "base.apk")],
    join(compiled, "res.zip"),
    ...(debug ? ["-R", join(compiled, "res-debug.zip")] : []),
  ]);
};

const compileJava = async (bloodJava: string, { debug }: Build): Promise<void> => {
  const jars = await fetchJars();
  const classes = join(out, "classes");
  const sources = (
    await Promise.all(
      [join(root, "java"), join(out, "gen"), bloodJava].map((path) => filesUnder(path, ".java")),
    )
  ).flat();
  await run([
    ...["javac", "--release", "17", "-nowarn", "-encoding", "UTF-8"],
    ...["-classpath", [androidJar, ...jars].join(delimiter)],
    ...["-d", classes],
    ...sources,
  ]);
  await run([
    ...[buildTool("d8"), debug ? "--debug" : "--release", "--min-api", MIN_API, "--lib", androidJar],
    ...["--output", join(out, "apk")],
    ...(await filesUnder(classes, ".class")),
    ...jars,
  ]);
};

/** The key every build is signed with. Android takes an app as an update only when the same key signed
 * it, so every checkout on this computer uses this one, and it outlives them. */
const debugKey = async (): Promise<string> => {
  const data = process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share");
  const directory = join(data, "corvi", "android");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const key = join(directory, "debug.keystore");
  if (!existsSync(key))
    await run([
      ...["keytool", "-genkeypair", "-keystore", key, "-storepass", "android", "-alias", "debug"],
      ...["-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=Corvi debug"],
    ]);
  return key;
};

const packageApk = async ({ debug }: Build): Promise<string> => {
  const names = ["base.apk", "aligned.apk", debug ? "corvi-debug.apk" : "corvi.apk"];
  const [base, aligned, apk] = names.map((name) => join(out, name));
  if (base === undefined || aligned === undefined || apk === undefined) throw new Error("unreachable");
  // Stored, not compressed: Android maps the library and the font straight from the APK.
  await run(["zip", "-q", "-r", "-0", base, "."], join(out, "apk"));
  await run([buildTool("zipalign"), "-f", "-P", "16", "4", base, aligned]);
  await run([
    ...[buildTool("apksigner"), "sign", "--ks", await debugKey(), "--ks-pass", "pass:android"],
    ...["--out", apk, aligned],
  ]);
  return apk;
};

const adb = (serial: string | undefined, ...args: readonly string[]): Promise<string> =>
  run([join(sdk, "platform-tools", "adb"), ...(serial === undefined ? [] : ["-s", serial]), ...args]);

const install = async (apk: string, serial: string | undefined): Promise<void> => {
  await adb(serial, "install", "-r", apk).catch((failure: unknown) => {
    const refusal = refusalOf(String(failure));
    throw refusal === undefined ? failure : new Error(refusal);
  });
  await adb(serial, "shell", "am", "start", "-n", "nl.wwbakker.corvi/.MainActivity");
};

const readId = async (debug: boolean): Promise<string> => {
  const known = await run(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...PARTS],
    workspace,
  );
  // A file that was deleted and not committed yet is still listed.
  const paths = inputsOf(
    known.split("\0").filter((name) => name !== "" && existsSync(join(workspace, name))),
  );
  return idOf(
    await Promise.all(
      paths.map(async (name) => ({ path: name, contents: await readFile(join(workspace, name)) })),
    ),
    debug,
  );
};

const build = async (made: Build): Promise<string> => {
  for (const stale of ["AndroidManifest.xml", "apk", "classes", "gen", "libraries", "res"])
    await rm(join(out, stale), { recursive: true, force: true });
  await mkdir(join(out, "classes"), { recursive: true });
  const bloodJava = await placeHost();
  const javaSide = linkResources(made).then(() => compileJava(bloodJava, made));
  await Promise.all([compileNative(), placeFont(), javaSide]);
  return packageApk(made);
};

/** The two files in the directory given to `--offer`; the server reads them there (`corvi_updates`). */
const APP_FILE = "corvi.apk";
const OFFER_FILE = "offer.json";

type Offer = {
  /** What it was built from. The installed app knows its own: another one is an update, also when it is older. */
  readonly id: string;
  readonly sha256: string;
  /** In bytes. */
  readonly size: number;
  /** The checkout it was built from. */
  readonly root: string;
  readonly builtAt: string;
};

const sha256Of = async (file: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

/** What `directory` offers now, when it is whole. */
const readOffer = async (directory: string): Promise<Offer | undefined> => {
  try {
    const offer = JSON.parse(await readFile(join(directory, OFFER_FILE), "utf8")) as Offer;
    return (await sha256Of(join(directory, APP_FILE))) === offer.sha256 ? offer : undefined;
  } catch {
    return undefined;
  }
};

/** Put a file in place whole: a phone may be reading the one before it. */
const place = async (file: string, write: (temporary: string) => Promise<void>): Promise<void> => {
  await write(`${file}.new`);
  await rename(`${file}.new`, file);
};

/** Make `directory` offer the app of this checkout. The server offers it once it started after `builtAt`, so
 * an app of the same sources and checkout keeps its time, and stays on offer. */
const offer = async (directory: string, made: Build): Promise<void> => {
  const checkout = resolve(root, "../..");
  const [apk, about] = [join(directory, APP_FILE), join(directory, OFFER_FILE)];
  const before = await readOffer(directory);
  if (before?.id === made.id && before.root === checkout) return;
  // From here on the old app is not this checkout's, also when the build fails or is cut off.
  await rm(about, { force: true });
  if (before?.id !== made.id) {
    const built = await build(made);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await place(apk, (temporary) => copyFile(built, temporary));
  }
  const contents = await readFile(apk);
  const offered: Offer = {
    id: made.id,
    sha256: createHash("sha256").update(contents).digest("hex"),
    size: contents.length,
    root: checkout,
    builtAt: new Date().toISOString(),
  };
  await place(about, (temporary) => writeFile(temporary, JSON.stringify(offered, null, 2) + "\n"));
};

const main = async (args: readonly string[]): Promise<void> => {
  const valueOf = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at === -1 ? undefined : args[at + 1];
  };
  // The tools were looked for above.
  if (args.includes("--check")) return;
  if (args.includes("--phones")) {
    console.log(JSON.stringify(phonesOf(await adb(undefined, "devices", "-l"))));
    return;
  }
  const debug = args.includes("--debug");
  const directory = valueOf("--offer");
  if (directory !== undefined) {
    // It is a step of an update.
    Object.assign(environment, installSettings(environment));
    return offer(directory, { id: await readId(debug), debug });
  }
  const apk = valueOf("--built") ?? (await build({ id: await readId(debug), debug }));
  console.log(apk);
  if (args.includes("--install")) await install(apk, valueOf("--serial"));
};

await main(process.argv.slice(2)).catch(stop);
