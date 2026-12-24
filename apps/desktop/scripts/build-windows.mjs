#!/usr/bin/env node
// Build the Windows desktop app in one go: the installer a release ships.
//
//   node apps/desktop/scripts/build-windows.mjs [--version x.y.z] [--no-bundle] [--no-build] [--config <file>]...
//
// 1. bundle-runtime.mjs: the pinned Node and the app's packages into src-tauri/resources/ (checked outside the repo).
// 2. `cargo tauri build --bundles nsis` with tauri.bundle.json (the resources) and the version.
// 3. Prints the installer's path, size and SHA-256.
//
// The result is `src-tauri/target/release/bundle/nsis/Inspa_<version>_x64-setup.exe`: it installs for the current
// user (no administrator prompt) and needs no Node on the machine. It is NOT code-signed unless a --config sets
// `bundle.windows.certificateThumbprint` (the release workflow writes one when its certificate secret exists; Tauri
// then signs inspa-desktop.exe and the installer with signtool): otherwise SmartScreen warns on first run.
//
// --version   the app's version (default: the CLI's, packages/cli/package.json), exactly x.y.z
// --no-bundle reuse src-tauri/resources/ as it is (after a change to the Rust shell only)
// --no-build  passed to bundle-runtime.mjs: reuse the packages' dist/ folders
// --config    one more Tauri config file merged over tauri.bundle.json (repeatable), relative to src-tauri/
//
// Needs, once per machine: Rust (rustup, the MSVC toolchain), Visual Studio's C++ build tools, and
// `cargo install tauri-cli --version 2.12.4 --locked`. Tauri downloads NSIS itself the first time.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCT = join(DESKTOP, "..", "..");
const TAURI = join(DESKTOP, "src-tauri");

/** A version as the installer and the release need it: exactly x.y.z. */
export function isVersion(v) {
  return typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v);
}

export function parseArgs(argv, fallbackVersion) {
  const value = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const version = value("--version") ?? fallbackVersion;
  if (!isVersion(version)) throw new Error(`--version needs x.y.z (got ${JSON.stringify(version)})`);
  const configs = [];
  argv.forEach((a, i) => {
    if (a !== "--config") return;
    const file = argv[i + 1];
    if (!file || file.startsWith("--")) throw new Error("--config needs a file");
    configs.push(file);
  });
  return { version, bundle: !argv.includes("--no-bundle"), build: !argv.includes("--no-build"), configs };
}

/** `cargo tauri build`'s arguments: the resources, the extra configs, then the version (which nothing overrides). */
export function tauriBuildArgs(opts) {
  const configs = ["tauri.bundle.json", ...opts.configs].flatMap((c) => ["--config", c]);
  return ["tauri", "build", "--bundles", "nsis", ...configs, "--config", JSON.stringify({ version: opts.version }), "--", "--locked"];
}

/** Does one of the extra configs give Tauri a certificate to sign with? */
function signs(opts) {
  return opts.configs.some((c) => {
    try {
      return Boolean(JSON.parse(readFileSync(resolve(TAURI, c), "utf8")).bundle?.windows?.certificateThumbprint);
    } catch {
      return false;
    }
  });
}

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { stdio: "inherit", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.slice(0, 3).join(" ")} failed (${r.error?.message ?? `exit ${r.status}`})`);
}

function has(cmd, argv) {
  return spawnSync(cmd, argv, { stdio: "ignore" }).status === 0;
}

export function main(argv) {
  if (process.platform !== "win32") throw new Error("this builds the Windows app and runs on Windows only (macOS: see the README)");
  const cliVersion = JSON.parse(readFileSync(join(PRODUCT, "packages", "cli", "package.json"), "utf8")).version;
  const opts = parseArgs(argv, cliVersion);
  if (!has("cargo", ["--version"])) throw new Error("cargo is not on PATH: install Rust from https://rustup.rs (the MSVC toolchain)");
  if (!has("cargo", ["tauri", "--version"])) throw new Error("the Tauri CLI is missing: cargo install tauri-cli --version 2.12.4 --locked");

  if (opts.bundle) {
    run(process.execPath, [join(DESKTOP, "scripts", "bundle-runtime.mjs"), "--target", "x86_64-pc-windows-msvc", ...(opts.build ? [] : ["--no-build"])], {
      cwd: PRODUCT,
    });
  } else if (
    !existsSync(join(TAURI, "resources", "runtime", "node.exe")) ||
    !existsSync(join(TAURI, "resources", "app", "node_modules", "inspa", "bin", "inspa.js"))
  ) {
    throw new Error("--no-bundle, but src-tauri/resources/ has no runtime and app yet: run once without it");
  }

  // Installers of earlier versions would be left next to the new one.
  const out = join(TAURI, "target", "release", "bundle", "nsis");
  rmSync(out, { recursive: true, force: true });
  run("cargo", tauriBuildArgs(opts), { cwd: TAURI });

  const installers = existsSync(out) ? readdirSync(out).filter((f) => f.endsWith("-setup.exe")) : [];
  if (installers.length !== 1) throw new Error(`expected one installer in ${out}, found ${installers.length}`);
  const file = join(out, installers[0]);
  const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  console.log(`\nInspa ${opts.version} for Windows:`);
  console.log(`  ${file}`);
  console.log(`  ${Math.round((statSync(file).size / 1024 / 1024) * 10) / 10} MiB, SHA-256 ${sha256}`);
  if (!signs(opts)) console.log(`  not code-signed: SmartScreen warns on first run`);
  return { file, sha256, version: opts.version };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`build-windows: ${e.message}`);
    process.exit(1);
  }
}
