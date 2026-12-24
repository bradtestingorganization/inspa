#!/usr/bin/env node
// Sign the built Inspa.app, put it in a disk image, and notarize the image when the credentials exist (#7).
//
//   node apps/desktop/scripts/package-macos.mjs --app <Inspa.app> --out <Inspa-x.y.z-macos-arm64.dmg>
//     [--identity "Developer ID Application: …"] [--notarize] [--inventory src-tauri/resources/macho.txt]
//
// Without --identity the app is signed ad-hoc (`codesign --deep -s -`): it runs, but Gatekeeper warns on first open.
// With --identity every Mach-O in the inventory (bundle-runtime.mjs writes it; today only runtime/bin/node) is
// re-signed first, inside out, with the hardened runtime, a secure timestamp and src-tauri/entitlements.plist, then
// the app and the disk image. --notarize (needs --identity) submits the image with `xcrun notarytool` using an App
// Store Connect API key from the environment (APPLE_API_KEY_ID, APPLE_API_ISSUER, APPLE_API_KEY_PATH) and staples
// the ticket to it.
//
// The app is signed BEFORE the image is made, so the image holds the signed app (Tauri's own dmg would hold the app
// as cargo left it). The image has the app and a link to /Applications, in a window laid out by src-tauri/installer/:
// the background is drawn by brand-images.mjs, and dmg.DS_Store is the Finder's own record of the window (its size, the
// background and where the two icons sit). That record names the volume "Inspa", so a renamed app needs a new one
// (apps/desktop/README.md, "The disk image's window").
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const TAURI = join(DESKTOP, "src-tauri");
const INSTALLER = join(TAURI, "installer");

/** The environment variables --notarize reads: an App Store Connect API key. */
export const NOTARY_ENV = ["APPLE_API_KEY_ID", "APPLE_API_ISSUER", "APPLE_API_KEY_PATH"];

export function parseArgs(argv) {
  const value = (flag) => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  const opts = {
    app: value("--app"),
    out: value("--out"),
    identity: value("--identity") || undefined,
    notarize: argv.includes("--notarize"),
    inventory: value("--inventory") ?? join(TAURI, "resources", "macho.txt"),
    entitlements: value("--entitlements") ?? join(TAURI, "entitlements.plist"),
  };
  if (!opts.app || !opts.app.endsWith(".app")) throw new Error("--app needs the path of the built .app");
  if (!opts.out || !opts.out.endsWith(".dmg")) throw new Error("--out needs the path of the .dmg to write");
  if (opts.identity === "-") opts.identity = undefined;
  if (opts.notarize && !opts.identity) throw new Error("--notarize needs --identity: Apple notarizes only Developer ID signed code");
  return opts;
}

/** The inventory's entries: paths under Contents/Resources, each relative and inside it. */
export function readInventory(text) {
  const entries = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  for (const e of entries) {
    const n = normalize(e);
    if (isAbsolute(e) || n.startsWith("..") || n !== e) throw new Error(`inventory entry outside the resources: ${JSON.stringify(e)}`);
  }
  return entries;
}

/**
 * Every command, in order, as [command, args]. `staging` is an empty folder the image is made from; `env` holds the
 * notary credentials when notarizing.
 */
export function plan({ app, out, identity, notarize, entitlements }, inventory, staging, env = {}) {
  const steps = [];
  if (identity) {
    const sign = ["--force", "--options", "runtime", "--timestamp", "--entitlements", entitlements, "--sign", identity];
    for (const entry of inventory) steps.push(["codesign", [...sign, join(app, "Contents", "Resources", entry)]]);
    steps.push(["codesign", [...sign, app]]);
  } else {
    steps.push(["codesign", ["--force", "--deep", "--sign", "-", app]]);
  }
  steps.push(["codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]]);
  steps.push(["ditto", [app, join(staging, basename(app))]]);
  steps.push(["ln", ["-s", "/Applications", join(staging, "Applications")]]);
  // The names dmg.DS_Store points at, and the volume's own icon (on the desktop and in the window's title bar).
  steps.push([
    "tiffutil",
    ["-cathidpicheck", join(INSTALLER, "dmg-background.png"), join(INSTALLER, "dmg-background@2x.png"), "-out", join(staging, ".background.tiff")],
  ]);
  steps.push(["cp", [join(INSTALLER, "dmg.DS_Store"), join(staging, ".DS_Store")]]);
  steps.push(["cp", [join(TAURI, "icons", "icon.icns"), join(staging, ".VolumeIcon.icns")]]);
  // The Finder shows that icon only when the volume's root has the "custom icon" flag, which hdiutil does not copy from
  // the folder: so make a writable image, set the flag on the mounted volume, then compress it.
  const writable = `${staging}.rw.dmg`;
  const mount = `${staging}.mount`;
  steps.push(["hdiutil", ["create", "-volname", basename(app, ".app"), "-srcfolder", staging, "-ov", "-format", "UDRW", writable]]);
  steps.push(["hdiutil", ["attach", writable, "-nobrowse", "-noautoopen", "-mountpoint", mount]]);
  steps.push(["SetFile", ["-a", "C", mount]]);
  steps.push(["hdiutil", ["detach", mount, "-force"]]);
  // ULMO (LZMA) downloads a third smaller than UDZO (zlib), and every macOS the app supports opens it (10.15 and up).
  steps.push(["hdiutil", ["convert", writable, "-ov", "-format", "ULMO", "-o", out]]);
  if (identity) steps.push(["codesign", ["--force", "--timestamp", "--sign", identity, out]]);
  if (notarize) {
    const missing = NOTARY_ENV.filter((k) => !env[k]);
    if (missing.length) throw new Error(`--notarize needs ${missing.join(", ")} in the environment`);
    steps.push([
      "xcrun",
      ["notarytool", "submit", out, "--key", env.APPLE_API_KEY_PATH, "--key-id", env.APPLE_API_KEY_ID, "--issuer", env.APPLE_API_ISSUER, "--wait"],
    ]);
    steps.push(["xcrun", ["stapler", "staple", out]]);
    steps.push(["xcrun", ["stapler", "validate", out]]);
  }
  return steps;
}

export function main(argv, env = process.env) {
  if (process.platform !== "darwin") throw new Error("this packages the macOS app and runs on macOS only");
  const opts = parseArgs(argv);
  if (!existsSync(opts.app)) throw new Error(`no app at ${opts.app}`);
  if (opts.identity && !existsSync(opts.entitlements)) throw new Error(`no entitlements at ${opts.entitlements}`);
  const inventory = opts.identity ? readInventory(readFileSync(opts.inventory, "utf8")) : [];
  for (const entry of inventory) {
    if (!existsSync(join(opts.app, "Contents", "Resources", entry))) throw new Error(`${entry} is in the inventory but not in the app`);
  }
  const staging = mkdtempSync(join(tmpdir(), "inspa-dmg-"));
  try {
    for (const [cmd, args] of plan(opts, inventory, staging, env)) {
      console.log(`$ ${cmd} ${args.join(" ")}`);
      const r = spawnSync(cmd, args, { stdio: "inherit" });
      if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed (${r.error?.message ?? `exit ${r.status}`})`);
    }
  } finally {
    // Still mounted only when a step failed in between; detaching what is not mounted just fails.
    if (existsSync(`${staging}.mount`)) spawnSync("hdiutil", ["detach", `${staging}.mount`, "-force"], { stdio: "ignore" });
    for (const path of [staging, `${staging}.rw.dmg`]) rmSync(path, { recursive: true, force: true });
  }
  const how = opts.notarize ? "signed, notarized and stapled" : opts.identity ? "signed, NOT notarized" : "ad-hoc signed only (Gatekeeper warns on first open)";
  console.log(`\n${opts.out}: ${how}`);
  return { out: opts.out, signed: Boolean(opts.identity), notarized: opts.notarize };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`package-macos: ${e.message}`);
    process.exit(1);
  }
}
