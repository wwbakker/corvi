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
 * It needs Blood (`workspace.blood` names the version), a JDK, `zip`, and the Android SDK with the
 * parts in `SDK` below. The Blood compiler makes the native library; javac, d8, aapt2, zipalign and
 * apksigner do the rest. Blood's own Android host files are taken from the package `package.lock`
 * pins, so they always match the Blood code compiled against them.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import { Schema } from "effect";

import {
  ANDROID_APP_FILE,
  ANDROID_OFFER_FILE,
  BuiltAndroidAppSchema,
  type BuiltAndroidApp,
} from "@corvi/contracts/android-app";
import { idOf, inputsOf, pinnedBlood } from "./inputs.ts";
import { phonesOf, refusalOf } from "./phones.ts";

const SDK = { platform: "android-35", buildTools: "35.0.0", ndk: "27.0.12077973" } as const;
/** The lowest Android the app runs on; `AndroidManifest.xml` says the same. */
const MIN_API = "28";

/** The terminal's font: no font of Android has the icons that prompts and agents print, and some of
 * their marks (⏺, ⏸) it draws as emoji. This one has them, and is narrow, which leaves a phone more
 * columns. The release is the one the web page's icon font comes from (`apps/web/src/node/fonts.ts`). */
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

/** OkHttp and what it needs, from Maven Central. */
const JARS = [
  {
    path: "com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.jar",
    sha256: "b1050081b14bb7a3a7e55a4d3ef01b5dcfabc453b4573a4fc019767191d5f4e0",
  },
  {
    path: "com/squareup/okio/okio-jvm/3.6.0/okio-jvm-3.6.0.jar",
    sha256: "67543f0736fc422ae927ed0e504b98bc5e269fda0d3500579337cb713da28412",
  },
  {
    path: "org/jetbrains/kotlin/kotlin-stdlib/1.9.10/kotlin-stdlib-1.9.10.jar",
    sha256: "55e989c512b80907799f854309f3bc7782c5b3d13932442d0379d5c472711504",
  },
] as const;

const root = resolve(import.meta.dir, "..");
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

// Blood's installer leaves it off the PATH.
const path = [process.env["PATH"], join(homedir(), ".blood", "bin")].join(delimiter);

/** The version `workspace.blood` names. A newer Blood refuses a checkout that names an old one, unless it
 * is told that the checkout can be trusted: this one is Corvi's own, which already runs. */
const bloodVersion = (): string =>
  process.env["BLOOD_TOOLCHAIN"] || pinnedBlood(readFileSync(join(root, "workspace.blood"), "utf8"));
const environment: Record<string, string | undefined> = {
  ...process.env,
  PATH: path,
};

const checkTools = (): void => {
  for (const [tool, from] of [
    ["blood", "Blood"],
    ["javac", "a JDK"],
    ["keytool", "a JDK"],
    ["zip", "zip"],
  ] as const)
    if (Bun.which(tool, { PATH: path }) === null) throw new Error(`${from} is not installed: no ${tool}`);
  // Of all the versions that can be installed beside each other, the build needs this one.
  const version = bloodVersion();
  environment["BLOOD_TOOLCHAIN"] = version;
  const blood = Bun.spawnSync(["blood", "--version"], { cwd: root, env: environment, stderr: "pipe" });
  if (!blood.success) throw new Error(blood.stderr.toString().trim() || `Blood ${version} does not run`);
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

/** Where Blood keeps the exact contents `package.lock` pins for one of its packages. */
const lockedPackage = async (name: string): Promise<string> => {
  const lock = await readFile(join(root, "package.lock"), "utf8");
  const entry = lock.split("LockedDep {").find((text) => text.includes(`name: "${name}"`));
  const hash = entry === undefined ? undefined : /hash: "blake3:([0-9a-f]+)"/.exec(entry)?.[1];
  if (hash === undefined) throw new Error(`package.lock pins no ${name}`);
  const cache = process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
  const directory = join(cache, "blood", "v1", "pkgs", hash);
  if (!existsSync(directory)) throw new Error(`${name} is not in Blood's cache: ${directory}`);
  return directory;
};

/** Put Blood's Android host next to the app's own C, where the includes in it expect it. */
const placeHost = async (): Promise<string> => {
  await run(["blood", "pkg", "fetch"]);
  const [ui, android] = await Promise.all([lockedPackage("ui"), lockedPackage("ui.android")]);
  const [hostDirectory, macDirectory] = [join(nativePackage, "android"), join(nativePackage, "mac")];
  const headers = ["ui_host_abi.h", "ui_host_abi_gen.h", "ui_clips.h", "ui_icons.h"];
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
  await run(
    ["blood", "build", "corvi_android", "--emit", "cdylib", "--target", "android-arm64", "-o", library],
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

const fetchJars = (): Promise<readonly string[]> =>
  Promise.all(JARS.map(({ path, sha256 }) => pinned(`https://repo1.maven.org/maven2/${path}`, sha256)));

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
    ...["--manifest", join(root, "AndroidManifest.xml")],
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
  const known = await run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."]);
  // A file that was deleted and not committed yet is still listed.
  const paths = inputsOf(known.split("\0").filter((name) => name !== "" && existsSync(join(root, name))));
  return idOf(
    await Promise.all(
      paths.map(async (name) => ({ path: name, contents: await readFile(join(root, name)) })),
    ),
    debug,
  );
};

const build = async (made: Build): Promise<string> => {
  for (const stale of ["apk", "classes", "gen", "res"])
    await rm(join(out, stale), { recursive: true, force: true });
  await mkdir(join(out, "classes"), { recursive: true });
  const bloodJava = await placeHost();
  const javaSide = linkResources(made).then(() => compileJava(bloodJava, made));
  await Promise.all([compileNative(), placeFont(), javaSide]);
  return packageApk(made);
};

const sha256Of = async (file: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

/** What `directory` offers now, when it is whole. */
const readOffer = async (directory: string): Promise<BuiltAndroidApp | undefined> => {
  try {
    const text = await readFile(join(directory, ANDROID_OFFER_FILE), "utf8");
    const offer = Schema.decodeUnknownSync(Schema.fromJsonString(BuiltAndroidAppSchema))(text);
    return (await sha256Of(join(directory, ANDROID_APP_FILE))) === offer.sha256 ? offer : undefined;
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
  const [apk, about] = [join(directory, ANDROID_APP_FILE), join(directory, ANDROID_OFFER_FILE)];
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
  const offered: BuiltAndroidApp = {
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
  if (directory !== undefined) return offer(directory, { id: await readId(debug), debug });
  const apk = valueOf("--built") ?? (await build({ id: await readId(debug), debug }));
  console.log(apk);
  if (args.includes("--install")) await install(apk, valueOf("--serial"));
};

await main(process.argv.slice(2)).catch(stop);
