import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  diagnoseInstallFailure,
  installArgs,
  installText,
  lockfilePackageCount,
  newInstallProgress,
  packagesPresent,
  parseInstallLine,
  runInstall,
  scrubSecrets,
  type InstallOptions,
  type InstallPhase,
  type InstallStep,
} from "./install.js";
import { needsInstall, type PackageManager } from "./package-manager.js";
import { fakeCredentialUrl } from "../../test-secrets.js";

// Real output, recorded on 2026-11-14 from installs of a tiny project (is-odd + esbuild, which has a
// build script) with npm 10.9.9 (`--loglevel=info`), pnpm 9.15.4 and 12.18.0 (`--reporter=append-only`),
// Yarn 1.22.22, Yarn 4.5.3 and Bun 1.4.4, and from provoked failures: a registry address nobody listens
// on (off-*), a local registry that answers 401 (auth-*), `engines.node: ">=99"` (eng-*), and a
// dependency whose install script is `node-gyp rebuild` without sources (nat-*). Machine paths are
// shortened, node-gyp's argument dump and inner stack frames are cut; nothing else is changed.
// prettier-ignore
const RECORDED: Record<string, string[]> = {
  "auth-bun": [
    "bun install v1.4.4 (38afee6c8)",
    "Resolving dependencies",
    "Resolved, downloaded and extracted [1]",
    "error: GET http://127.0.0.1:48731/@acme%2fui - 401",
    "error: @acme/ui@1.0.0 failed to resolve",
  ],
  "auth-npm": [
    "npm info using npm@10.9.9",
    "npm info using node@v22.23.4",
    "npm http fetch GET 401 http://127.0.0.1:48731/npm 24ms",
    "npm http fetch GET 401 http://127.0.0.1:48731/@acme%2fui 11ms (cache skip)",
    "npm error code E401",
    "npm error Unable to authenticate, your authentication token seems to be invalid.",
    "npm error To correct this please try logging in again with:",
    "npm error   npm login",
    "npm error A complete log of this run can be found in: /Users/me/c-e2/_logs/2026-11-14T23_00_48_736Z-debug-0.log",
  ],
  "auth-pnpm": [
    " ERR_PNPM_FETCH_401  GET http://127.0.0.1:48731/@acme%2Fui: Unauthorized - 401",
    "",
    "This error happened while installing a direct dependency of /Users/me/auth-pnpm",
    "",
    "No authorization header was set for the request.",
    "",
    "No authorization settings were found in the configs.",
    'Try to log in to the registry by running "pnpm login"',
    "or add the auth tokens manually to the ~/.npmrc file.",
  ],
  "auth-yarn": [
    "yarn install v1.22.22",
    "info No lockfile found.",
    "[1/4] Resolving packages...",
    "error Error: http://127.0.0.1:48731/@acme%2fui: authentication required",
    "    at Request.emit (node:events:519:28)",
    "    at Request.emit (node:events:519:28)",
    "    at Object.onceWrapper (node:events:633:28)",
    "    at IncomingMessage.emit (node:events:531:35)",
    "    at endReadableNT (node:internal/streams/readable:1698:12)",
    "    at process.processTicksAndRejections (node:internal/process/task_queues:89:21)",
    "info Visit https://yarnpkg.com/en/docs/cli/install for documentation about this command.",
  ],
  "eng-npm": [
    "npm info using npm@10.9.9",
    "npm info using node@v22.23.4",
    "npm error code EBADENGINE",
    "npm error engine Unsupported engine",
    "npm error engine Not compatible with your version of node/npm: undefined",
    "npm error notsup Not compatible with your version of node/npm: undefined",
    'npm error notsup Required: {"node":">=99"}',
    'npm error notsup Actual:   {"npm":"10.9.9","node":"v22.23.4"}',
    "npm error A complete log of this run can be found in: /Users/me/.npm/_logs/2026-11-14T23_00_50_228Z-debug-0.log",
  ],
  "eng-yarn": [
    "yarn install v1.22.22",
    "info No lockfile found.",
    "[1/5] Validating package.json...",
    'error tiny@: The engine "node" is incompatible with this module. Expected version ">=99". Got "22.23.4"',
    "error Found incompatible module.",
    "info Visit https://yarnpkg.com/en/docs/cli/install for documentation about this command.",
  ],
  "nat-npm": [
    "npm info using npm@10.9.9",
    "npm info using node@v22.23.4",
    "npm info run fast-native@1.0.0 install node_modules/fast-native node-gyp rebuild",
    "npm http fetch POST 200 https://registry.npmjs.org/-/npm/v1/security/advisories/bulk 213ms",
    "npm info run fast-native@1.0.0 install { code: 1, signal: null }",
    "npm error code 1",
    "npm error path /Users/me/nat-npm/node_modules/fast-native",
    "npm error command failed",
    "npm error command sh -c node-gyp rebuild",
    "npm error gyp info it worked if it ends with ok",
    "npm error gyp info using node-gyp@11.5.0",
    "npm error gyp info using node@22.23.4 | darwin | arm64",
    'npm error gyp info find Python using Python version 3.9.6 found at "/Library/Developer/CommandLineTools/usr/bin/python3"',
    "npm error gyp info spawn /Library/Developer/CommandLineTools/usr/bin/python3",
    "npm error gyp: binding.gyp not found (cwd: /Users/me/nat-npm/node_modules/fast-native) while trying to load binding.gyp",
    "npm error gyp ERR! configure error ",
    "npm error gyp ERR! stack Error: `gyp` failed with exit code: 1",
    "npm error gyp ERR! System Darwin 25.4.0",
    'npm error gyp ERR! command "/usr/local/bin/node" "/usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js" "rebuild"',
    "npm error gyp ERR! cwd /Users/me/nat-npm/node_modules/fast-native",
    "npm error gyp ERR! node -v v22.23.4",
    "npm error gyp ERR! node-gyp -v v11.5.0",
    "npm error gyp ERR! not ok",
    "npm error A complete log of this run can be found in: /Users/me/.npm/_logs/2026-11-14T23_00_51_215Z-debug-0.log",
  ],
  "nat-pnpm": [
    "Progress: resolved 1, reused 0, downloaded 0, added 0",
    "Packages: +1",
    "+",
    "Progress: resolved 1, reused 1, downloaded 0, added 1, done",
    ".../node_modules/fast-native install$ node-gyp rebuild",
    ".../node_modules/fast-native install: gyp info it worked if it ends with ok",
    ".../node_modules/fast-native install: gyp info using node-gyp@10.3.1",
    ".../node_modules/fast-native install: gyp info using node@22.23.4 | darwin | arm64",
    '.../node_modules/fast-native install: gyp info find Python using Python version 3.9.6 found at "/Library/Developer/CommandLineTools/usr/bin/python3"',
    ".../node_modules/fast-native install: gyp info spawn /Library/Developer/CommandLineTools/usr/bin/python3",
    ".../node_modules/fast-native install: gyp: binding.gyp not found (cwd: /Users/me/nat-pnpm/node_modules/.pnpm/fast-native@file+..+native-dep/node_modules/fast-native) while trying to load binding.gyp",
    ".../node_modules/fast-native install: gyp ERR! configure error ",
    ".../node_modules/fast-native install: gyp ERR! stack Error: `gyp` failed with exit code: 1",
    ".../node_modules/fast-native install: gyp ERR! System Darwin 25.4.0",
    '.../node_modules/fast-native install: gyp ERR! command "/usr/local/bin/node" "/Users/me/corepack/v1/pnpm/9.15.4/dist/node_modules/node-gyp/bin/node-gyp.js" "rebuild"',
    ".../node_modules/fast-native install: gyp ERR! cwd /Users/me/nat-pnpm/node_modules/.pnpm/fast-native@file+..+native-dep/node_modules/fast-native",
    ".../node_modules/fast-native install: gyp ERR! node -v v22.23.4",
    ".../node_modules/fast-native install: gyp ERR! node-gyp -v v10.3.1",
    ".../node_modules/fast-native install: gyp ERR! not ok ",
    ".../node_modules/fast-native install: Failed",
    " ELIFECYCLE  Command failed with exit code 1.",
  ],
  "nat-yarn": [
    "yarn install v1.22.22",
    "info No lockfile found.",
    "[1/4] Resolving packages...",
    "[2/4] Fetching packages...",
    "[3/4] Linking dependencies...",
    "[4/4] Building fresh packages...",
    "error /Users/me/nat-yarn/node_modules/fast-native: Command failed.",
    "Exit code: 1",
    "Command: node-gyp rebuild",
    "Arguments: ",
    "Directory: /Users/me/nat-yarn/node_modules/fast-native",
    "Output:",
    "gyp info it worked if it ends with ok",
    "gyp info using node-gyp@11.5.0",
    "gyp info using node@22.23.4 | darwin | arm64",
    'gyp info find Python using Python version 3.9.6 found at "/Library/Developer/CommandLineTools/usr/bin/python3"',
    "",
    "gyp info spawn /Library/Developer/CommandLineTools/usr/bin/python3",
    "gyp: binding.gyp not found (cwd: /Users/me/nat-yarn/node_modules/fast-native) while trying to load binding.gyp",
    "gyp ERR! configure error ",
    "gyp ERR! stack Error: `gyp` failed with exit code: 1",
    "gyp ERR! System Darwin 25.4.0",
    'gyp ERR! command "/usr/local/bin/node" "/usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js" "rebuild"',
    "gyp ERR! cwd /Users/me/nat-yarn/node_modules/fast-native",
    "gyp ERR! node -v v22.23.4",
    "gyp ERR! node-gyp -v v11.5.0",
    "gyp ERR! not ok",
    "info Visit https://yarnpkg.com/en/docs/cli/install for documentation about this command.",
  ],
  "off-bun": [
    "bun install v1.4.4 (38afee6c8)",
    "Resolving dependencies",
    "Resolved, downloaded and extracted [6]",
    "error: ConnectionRefused downloading package manifest is-odd",
    "error: is-odd@3.0.1 failed to resolve",
  ],
  "off-npm": [
    "npm info using npm@10.9.9",
    "npm info using node@v22.23.4",
    "npm http fetch GET http://127.0.0.1:9/npm attempt 1 failed with ECONNREFUSED",
    "npm http fetch GET http://127.0.0.1:9/is-odd attempt 1 failed with ECONNREFUSED",
    "npm error code ECONNREFUSED",
    "npm error syscall connect",
    "npm error errno ECONNREFUSED",
    "npm error FetchError: request to http://127.0.0.1:9/is-odd failed, reason: connect ECONNREFUSED 127.0.0.1:9",
    "npm error   code: 'ECONNREFUSED',",
    "npm error   errno: 'ECONNREFUSED',",
    "npm error   syscall: 'connect',",
    "npm error   address: '127.0.0.1',",
    "npm error   port: 9,",
    "npm error   type: 'system',",
    "npm error   requiredBy: '.'",
    "npm error }",
    "npm error",
    "npm error If you are behind a proxy, please make sure that the",
    "npm error 'proxy' config is set properly.  See: 'npm help config'",
    "npm error A complete log of this run can be found in: /Users/me/c-e1/_logs/2026-11-14T23_00_44_439Z-debug-0.log",
  ],
  "off-pnpm": [
    " ERR_PNPM_META_FETCH_FAIL  GET http://127.0.0.1:9/is-odd: request to http://127.0.0.1:9/is-odd failed, reason: connect ECONNREFUSED 127.0.0.1:9",
    "",
    "This error happened while installing a direct dependency of /Users/me/off-pnpm",
  ],
  "off-yarn": [
    "yarn install v1.22.22",
    "info No lockfile found.",
    "[1/4] Resolving packages...",
    "error Error: connect ECONNREFUSED 127.0.0.1:9",
    "    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1638:16)",
    "info Visit https://yarnpkg.com/en/docs/cli/install for documentation about this command.",
  ],
  "ok-bun": [
    "bun install v1.4.4 (38afee6c8)",
    "Resolving dependencies",
    "Resolved, downloaded and extracted [59]",
    "Saved lockfile",
    "",
    "+ esbuild@0.21.5 (v0.28.2 available)",
    "+ is-odd@3.0.1",
    "",
    "4 packages installed [346.00ms]",
  ],
  "ok-npm": [
    "npm info using npm@10.9.9",
    "npm info using node@v22.23.4",
    "npm http fetch GET 200 https://registry.npmjs.org/is-odd 84ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/npm 184ms",
    "npm http fetch GET 200 https://registry.npmjs.org/esbuild 100ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2faix-ppc64 98ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-arm 110ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fnetbsd-x64 114ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fwin32-x64 217ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fwin32-ia32 111ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-x64 230ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fsunos-x64 232ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-ia32 253ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fdarwin-x64 278ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fandroid-arm 75ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-arm64 65ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fandroid-x64 78ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-ppc64 71ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2ffreebsd-x64 85ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-s390x 61ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fopenbsd-x64 106ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fwin32-arm64 109ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fandroid-arm64 116ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2fdarwin-arm64 120ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2ffreebsd-arm64 113ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-riscv64 109ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-loong64 117ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/is-number 35ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild%2flinux-mips64el 59ms (cache miss)",
    "npm http cache is-number@https://registry.npmjs.org/is-number/-/is-number-6.0.0.tgz 0ms (cache hit)",
    "npm http cache @esbuild/darwin-arm64@https://registry.npmjs.org/@esbuild/darwin-arm64/-/darwin-arm64-0.21.5.tgz 0ms (cache hit)",
    "npm http cache is-odd@https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz 0ms (cache hit)",
    "npm http cache esbuild@https://registry.npmjs.org/esbuild/-/esbuild-0.21.5.tgz 0ms (cache hit)",
    "npm http fetch GET 200 https://registry.npmjs.org/is-number/-/is-number-6.0.0.tgz 97ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz 98ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/esbuild/-/esbuild-0.21.5.tgz 116ms (cache miss)",
    "npm http fetch GET 200 https://registry.npmjs.org/@esbuild/darwin-arm64/-/darwin-arm64-0.21.5.tgz 336ms (cache miss)",
    "npm info run esbuild@0.21.5 postinstall node_modules/esbuild node install.js",
    "npm info run esbuild@0.21.5 postinstall { code: 0, signal: null }",
    "",
    "added 4 packages in 3s",
    "npm notice",
    "npm notice New major version of npm available! 10.9.9 -> 12.2.2",
    "npm notice Changelog: https://github.com/npm/cli/releases/tag/v12.2.2",
    "npm notice To update run: npm install -g npm@12.2.2",
    "npm notice",
    "npm info ok",
  ],
  "ok-pnpm12": [
    "Downloading the pnpm 12.18.0 binary for darwin-arm64...",
    "Progress: resolved 0, reused 0, downloaded 1, added 0",
    "Packages are cloned from the content-addressable store to the virtual store.",
    "  Content-addressable store is at: /Users/me/pnpmstore/v11",
    "  Virtual store is at:             node_modules/.pnpm",
    "Packages: +4",
    "++++",
    "Progress: resolved 4, reused 0, downloaded 4, added 4, done",
    "",
    "dependencies:",
    "+ esbuild 0.21.5",
    "+ is-odd 3.0.1",
    "",
    "Error: ERR_PNPM_IGNORED_BUILDS",
    "",
    "  × installing dependencies",
    "  ╰─▶ Ignored build scripts: esbuild@0.21.5",
    '  help: Run "pnpm approve-builds" to pick which dependencies should be allowed',
    "        to run scripts.",
  ],
  "ok-pnpm9": [
    "Progress: resolved 1, reused 0, downloaded 0, added 0",
    "Packages: +4",
    "++++",
    "Progress: resolved 26, reused 0, downloaded 4, added 4, done",
    ".../esbuild@0.21.5/node_modules/esbuild postinstall$ node install.js",
    ".../esbuild@0.21.5/node_modules/esbuild postinstall: Done",
    "",
    "dependencies:",
    "+ esbuild 0.21.5 (0.28.2 is available)",
    "+ is-odd 3.0.1",
    "",
    "Done in 1.7s",
  ],
  "ok-yarn1": [
    "yarn install v1.22.22",
    "info No lockfile found.",
    "[1/4] Resolving packages...",
    "[2/4] Fetching packages...",
    "[3/4] Linking dependencies...",
    "[4/4] Building fresh packages...",
    "success Saved lockfile.",
    "Done in 3.71s.",
  ],
  "ok-yarn4": [
    "➤ YN0000: · Yarn 4.5.3",
    "➤ YN0000: ┌ Resolution step",
    "➤ YN0085: │ + esbuild@npm:0.21.5, is-odd@npm:3.0.1, @esbuild/aix-ppc64@npm:0.21.5, @esbuild/android-arm64@npm:0.21.5, @esbuild/android-arm@npm:0.21.5, and 21 more.",
    "➤ YN0000: └ Completed in 0s 478ms",
    "➤ YN0000: ┌ Fetch step",
    "➤ YN0013: │ 4 packages were added to the project (+ 9.54 MiB).",
    "➤ YN0000: └ Completed in 0s 282ms",
    "➤ YN0000: ┌ Link step",
    "➤ YN0007: │ esbuild@npm:0.21.5 must be built because it never has been before or the last one failed",
    "➤ YN0000: └ Completed in 0s 800ms",
    "➤ YN0000: · Done in 1s 576ms",
  ],
};

const rec = (name: string): string[] => {
  const lines = RECORDED[name];
  if (!lines) throw new Error(`no recording ${name}`);
  return lines;
};

/** Feed a recording through the parser; returns every phase and text it passed through, and the end state. */
function replay(pm: PackageManager, lines: string[], total: number | null = null) {
  const state = newInstallProgress(total);
  const phases: InstallPhase[] = [state.phase];
  const texts: string[] = [installText(state)];
  for (const line of lines) {
    parseInstallLine(pm, line, state);
    if (phases[phases.length - 1] !== state.phase) phases.push(state.phase);
    if (texts[texts.length - 1] !== installText(state)) texts.push(installText(state));
  }
  return { state, phases, texts };
}

describe("reading recorded install output", () => {
  it("npm: downloads are counted, build scripts are named, the summary gives the total", () => {
    const { state, phases, texts } = replay("npm", rec("ok-npm"), 4);
    expect(phases).toEqual(["preparing", "resolving", "downloading", "building"]);
    expect(texts).toContain("Working out which packages are needed");
    expect(texts).toContain("Getting 4 packages");
    expect(texts[texts.length - 1]).toBe("Building 1 package");
    expect(state.fetched.size).toBe(4);
    expect(state.added).toBe(4);
    expect(state.lastLine).toBe("added 4 packages in 3s");
  });

  it("pnpm 9: the total comes from its own output, then the build scripts", () => {
    const { state, phases, texts } = replay("pnpm", rec("ok-pnpm9"));
    expect(phases).toEqual(["preparing", "resolving", "downloading", "building"]);
    expect(texts).toContain("Getting 4 packages");
    expect(texts[texts.length - 1]).toBe("Building 1 package");
    expect(state).toMatchObject({ total: 4, added: 4 });
    expect(state.lastLine).toMatch(/^Done in/);
  });

  it("Yarn 1: its four numbered steps", () => {
    const { phases, texts } = replay("yarn", rec("ok-yarn1"));
    expect(phases).toEqual(["preparing", "resolving", "downloading", "linking", "building"]);
    expect(texts).toEqual(["Getting ready", "Working out which packages are needed", "Getting packages", "Putting the packages in place", "Building packages"]);
    // With a lockfile to count from, the designer sees a number.
    expect(replay("yarn", rec("ok-yarn1"), 412).texts).toContain("Getting 412 packages");
  });

  it("Yarn 4: its three steps, the number of packages, the package it builds", () => {
    const { state, phases, texts } = replay("yarn", rec("ok-yarn4"));
    expect(phases).toEqual(["preparing", "resolving", "downloading", "linking", "building"]);
    expect(texts).toContain("Getting 4 packages");
    expect(texts[texts.length - 1]).toBe("Building 1 package");
    expect([...state.building]).toEqual(["esbuild@npm:0.21.5"]);
  });

  it("Bun: resolving, getting, and the total at the end", () => {
    const { state, phases } = replay("bun", rec("ok-bun"));
    expect(phases).toEqual(["preparing", "resolving", "downloading", "linking"]);
    expect(state.added).toBe(4);
  });

  it("never shows request logs, progress bars or stack frames as the last line", () => {
    for (const [name, lines] of Object.entries(RECORDED)) {
      const pm = (name.split("-")[1] ?? "").replace(/\d+$/, "") as PackageManager;
      const state = newInstallProgress();
      for (const line of lines) {
        parseInstallLine(pm, line, state);
        expect(state.lastLine ?? "x", name).not.toMatch(/^$|^npm http|^\++$|^at \S+ \(|gyp info/);
      }
      expect(state.lastLine, name).not.toBeNull();
    }
  });

  it("counts several building packages once each", () => {
    const state = newInstallProgress();
    for (const pkg of ["esbuild@0.21.5", "sharp@0.33.5", "esbuild@0.21.5", "@parcel/watcher@2.5.0"]) {
      parseInstallLine("npm", `npm info run ${pkg} postinstall node_modules/${pkg.replace(/@[\d.]+$/, "")} node install.js`, state);
      parseInstallLine("npm", `npm info run ${pkg} postinstall { code: 0, signal: null }`, state);
    }
    expect(installText(state)).toBe("Building 3 packages");
  });
});

describe("diagnoseInstallFailure on recorded failures", () => {
  const diagnose = (name: string, dir?: string) => {
    const pm = (name.split("-")[1] ?? "") as PackageManager;
    return diagnoseInstallFailure({ log: rec(name), exitCode: 1, pm, dir });
  };

  it.each(["off-npm", "off-pnpm", "off-yarn", "off-bun"])("no network: %s", (name) => {
    const cause = diagnose(name);
    expect(cause.kind).toBe("offline");
    expect(cause.what).toMatch(/could not reach the package registry/);
    expect(cause.fix).toMatch(/internet connection/);
    expect(cause.evidence.length).toBeGreaterThan(0);
  });

  it.each(["auth-npm", "auth-pnpm", "auth-yarn", "auth-bun"])("a private registry wants a token: %s", (name) => {
    const cause = diagnose(name);
    expect(cause.kind).toBe("registry-auth");
    expect(cause.host).toBe("127.0.0.1");
    expect(cause.packageName).toBe("@acme/ui");
    expect(cause.what).toMatch(/private packages \(@acme\/ui\)/);
    expect(cause.fix).toMatch(/access token/);
  });

  it.each(["eng-npm", "eng-yarn"])("wrong Node version: %s", (name) => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-install-eng-"));
    try {
      const cause = diagnose(name, dir);
      expect(cause.kind).toBe("node-version");
      expect(cause.nodeVersion).toEqual({ current: "22.23.4", required: ">=99" });
      expect(cause.what).toContain(">=99");
      expect(cause.fix).toMatch(/Install Node\.js >=99 from nodejs\.org/);
      // The project's own .nvmrc is the better instruction (../diagnose reads it).
      writeFileSync(join(dir, ".nvmrc"), "v24.1.0\n");
      expect(diagnose(name, dir).nodeVersion?.required).toBe("24.1.0");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["nat-npm", "nat-pnpm", "nat-yarn"])("a native build failed: %s", (name) => {
    const cause = diagnose(name);
    expect(cause.kind).toBe("native-build");
    expect(cause.packageName).toBe("fast-native");
    expect(cause.what).toMatch(/The package fast-native could not be built on this computer/);
    expect(cause.fix).toMatch(/build tools/);
  });

  it("does not mistake a successful install's output for a cause, and says so when it knows nothing", () => {
    const cause = diagnoseInstallFailure({ log: [...rec("ok-yarn1"), "error Something nobody has seen before."], exitCode: 1, pm: "yarn" });
    expect(cause.kind).toBe("unknown");
    expect(cause.what).toMatch(/exit code 1/);
    expect(cause.evidence[cause.evidence.length - 1]).toBe("error Something nobody has seen before.");
    // An engine warning alone is not why an install failed.
    expect(diagnoseInstallFailure({ log: ["npm warn EBADENGINE Unsupported engine {", "boom"], exitCode: 1, pm: "npm" }).kind).toBe("unknown");
  });

  it("knows a full disk, a missing package and a folder it may not write", () => {
    expect(
      diagnoseInstallFailure({ log: ["npm error code ENOSPC", "npm error nospc ENOSPC: no space left on device, write"], exitCode: 1, pm: "npm" }).kind,
    ).toBe("disk-full");
    const missing = diagnoseInstallFailure({
      log: ["npm error code E404", "npm error 404  '@acme/tokens@^2.0.0' is not in this registry."],
      exitCode: 1,
      pm: "npm",
    });
    expect(missing).toMatchObject({ kind: "package-not-found", packageName: "@acme/tokens" });
    expect(missing.fix).toMatch(/private/);
    expect(diagnoseInstallFailure({ log: ["npm error code EACCES", "npm error syscall mkdir"], exitCode: 1, pm: "npm" }).kind).toBe("no-permission");
  });

  it("never repeats a token", () => {
    const secret = "npm_" + "a1B2".repeat(9);
    expect(scrubSecrets(`//registry.acme.dev/:_authToken=${secret}`)).not.toContain(secret);
    expect(scrubSecrets(`GET ${fakeCredentialUrl("https", "bob", "hunter2secret", "registry.acme.dev/@acme%2fui")} - 401`)).not.toContain("hunter2secret");
    expect(scrubSecrets(`authorization: Bearer ${secret}`)).not.toContain(secret);
    const cause = diagnoseInstallFailure({
      log: [`npm error code E401`, `npm error _authToken=${secret} was rejected by https://registry.acme.dev/`],
      exitCode: 1,
      pm: "npm",
    });
    expect(JSON.stringify(cause)).not.toContain(secret);
    expect(cause.host).toBe("registry.acme.dev");
  });
});

describe("lockfilePackageCount", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "inspa-install-lock-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("counts what npm will fetch here: no links, no other system's packages", () => {
    const packages: Record<string, unknown> = { "": { name: "app" }, "node_modules/ui": { link: true }, "packages/ui": {} };
    for (let i = 0; i < 411; i++) packages[`node_modules/dep-${i}`] = { version: "1.0.0" };
    packages["node_modules/@esbuild/here"] = { optional: true, os: [process.platform], cpu: [process.arch] };
    packages["node_modules/@esbuild/elsewhere"] = { optional: true, os: ["plan9"], cpu: ["mips"] };
    writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
    expect(lockfilePackageCount(dir, "npm")).toBe(412);
  });

  it("counts a v1 yarn.lock's entries and leaves the others to the manager's own output", () => {
    writeFileSync(
      join(dir, "yarn.lock"),
      '# yarn lockfile v1\n\n\nis-number@^6.0.0:\n  version "6.0.0"\n\n"is-odd@3.0.1", is-odd@^3.0.0:\n  version "3.0.1"\n  dependencies:\n    is-number "^6.0.0"\n',
    );
    expect(lockfilePackageCount(dir, "yarn")).toBe(2);
    expect(lockfilePackageCount(dir, "pnpm")).toBeNull();
    expect(lockfilePackageCount(join(dir, "nowhere"), "npm")).toBeNull();
  });
});

// Fake package managers on PATH: one small Node script under each manager's name. It prints the lines of
// the JSON file $FAKE_LINES a few at a time, then exits with $FAKE_EXIT, or stays alive ($FAKE_HANG) with
// a child process of its own, like a build script that never ends. Every pid goes to $FAKE_PIDS.
// Every third line goes to stderr, unless $FAKE_ONE_STREAM is set: stdout and stderr are two pipes, and
// the order their lines arrive in is not fixed, so a test that asserts on line order uses one (#1577).
const FAKE_PM = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_PIDS, process.pid + "\\n");
fs.writeFileSync(process.env.FAKE_ARGS, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), stdinIsTTY: Boolean(process.stdin.isTTY) }));
const lines = JSON.parse(fs.readFileSync(process.env.FAKE_LINES, "utf8"));
const pause = Number(process.env.FAKE_PAUSE || 0);
(async () => {
  for (let i = 0; i < lines.length; i++) {
    (i % 3 === 2 && !process.env.FAKE_ONE_STREAM ? process.stderr : process.stdout).write("\\u001b[2m" + lines[i] + "\\u001b[22m\\n");
    if (pause && i % 4 === 3) await new Promise((r) => setTimeout(r, pause));
  }
  if (process.env.FAKE_HANG) {
    const kid = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
    fs.appendFileSync(process.env.FAKE_PIDS, kid.pid + "\\n");
    process.on("SIGTERM", () => {}); // a manager that ignores a polite stop
    setInterval(() => {}, 1000);
  } else setTimeout(() => process.exit(Number(process.env.FAKE_EXIT || 0)), 20);
})();
`;

describe.skipIf(process.platform === "win32")("runInstall with fake package managers on PATH", () => {
  let tmp: string;
  let project: string;
  let bin: string;

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-install-")));
    project = join(tmp, "project");
    bin = join(tmp, "bin");
    mkdirSync(project);
    mkdirSync(bin);
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", private: true }));
    writeFileSync(join(tmp, "pids"), "");
    for (const name of ["npm", "pnpm", "yarn", "bun"]) {
      writeFileSync(join(bin, name), FAKE_PM);
      chmodSync(join(bin, name), 0o755);
    }
  });

  const pids = () => readFileSync(join(tmp, "pids"), "utf8").split("\n").filter(Boolean).map(Number);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // Every test: nothing the install started is still running.
  afterEach(async () => {
    for (const pid of pids()) {
      for (let i = 0; i < 150 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
      expect(alive(pid), `pid ${pid} is still running`).toBe(false);
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  const start = (pm: PackageManager, lines: string[], env: Record<string, string> = {}, extra: Partial<InstallOptions> = {}) => {
    writeFileSync(join(tmp, "lines.json"), JSON.stringify(lines));
    return runInstall({
      dir: project,
      pm,
      env: { PATH: bin, FAKE_LINES: join(tmp, "lines.json"), FAKE_PIDS: join(tmp, "pids"), FAKE_ARGS: join(tmp, "args.json"), ...env },
      ...extra,
    });
  };
  const invoked = (): { args: string[]; cwd: string; stdinIsTTY: boolean } => JSON.parse(readFileSync(join(tmp, "args.json"), "utf8"));
  const collect = async (run: AsyncIterable<InstallStep>) => {
    const steps: InstallStep[] = [];
    for await (const step of run) steps.push(step);
    return steps;
  };

  it.each([
    ["npm", "ok-npm"],
    ["pnpm", "ok-pnpm9"],
    ["yarn", "ok-yarn1"],
    ["yarn", "ok-yarn4"],
    ["bun", "ok-bun"],
  ] as const)("%s (%s): yields readable steps, ends on Done, keeps the whole log", async (pm, name) => {
    const run = start(pm, rec(name), { FAKE_PAUSE: "15" });
    const seen: InstallStep[] = [];
    run.onStep((s) => seen.push(s));
    const steps = await collect(run);
    const result = await run.result;

    expect(result.ok).toBe(true);
    expect(steps[0]).toMatchObject({ phase: "preparing", text: "Getting ready", lastLine: null });
    const last = steps[steps.length - 1];
    expect(last?.phase).toBe("done");
    expect(last?.text).toMatch(/^Done in \d+ s$/);
    expect(result.ok && result.summary).toBe(last?.text);
    expect(result.ok && result.added).toBe(name === "ok-yarn1" ? null : 4); // Yarn 1 prints no count
    // Plain words only: no step is a raw line of the manager's output, none carries control codes.
    for (const step of steps) {
      expect(step.text).toMatch(
        /^(Getting ready|Working out which packages are needed|Getting( \d+)? packages?( \(\d+ so far\))?|Putting the packages in place|Building( \d+)? packages?|Done in \d+ s)$/,
      );
      expect(step.elapsedMs).toBeGreaterThanOrEqual(0);
    }
    expect(new Set(steps.map((s) => s.phase)).size).toBeGreaterThanOrEqual(4);
    expect(steps.some((s) => s.lastLine !== null)).toBe(true);
    // onStep saw the steps that came after it subscribed; steps() and current() agree with the iterator.
    expect(steps.slice(-seen.length)).toEqual(seen);
    expect(run.steps()).toEqual(steps);
    expect(run.current()).toEqual(last);
    // Details: every line, in order per stream, without ANSI codes.
    expect([...result.log].sort()).toEqual([...rec(name)].sort());
    expect(run.log()).toEqual(result.log);
    // It ran the manager's install in the project, with nothing to type into.
    expect(invoked()).toMatchObject({ cwd: project, stdinIsTTY: false });
    expect(invoked().args).toEqual(installArgs(pm));
  });

  it("says how many packages it is getting and building, as the ticket words it", async () => {
    const packages: Record<string, unknown> = { "": {} };
    for (let i = 0; i < 412; i++) packages[`node_modules/dep-${i}`] = {};
    writeFileSync(join(project, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
    const lines = [
      "npm http fetch GET 200 https://registry.npmjs.org/dep-0 80ms (cache miss)",
      ...Array.from({ length: 40 }, (_, i) => `npm http fetch GET 200 https://registry.npmjs.org/dep-${i}/-/dep-${i}-1.0.0.tgz 90ms (cache miss)`),
      ...["esbuild@0.21.5", "sharp@0.33.5", "@parcel/watcher@2.5.0"].map((p) => `npm info run ${p} postinstall node_modules/x node install.js`),
      "",
      "added 412 packages in 48s",
    ];
    let clock = 1_000;
    const run = start("npm", lines, { FAKE_PAUSE: "10" }, { now: () => (clock += 250) });
    const texts = (await collect(run)).map((s) => s.text);
    expect(texts).toContain("Getting 412 packages");
    expect(texts).toContain("Building 3 packages");
    expect(texts[texts.length - 1]).toMatch(/^Done in \d+ s$/);
    // The count moves in `done` / `total`, not in the sentence.
    const getting = run.steps().filter((s) => s.phase === "downloading");
    expect(getting.every((s) => s.total === 412 && s.text === "Getting 412 packages")).toBe(true);
    expect(new Set(getting.map((s) => s.done)).size).toBeGreaterThan(1);
    expect(Math.max(...getting.map((s) => s.done ?? 0))).toBeLessThanOrEqual(40);
    expect((await run.result).ok).toBe(true);
  });

  it.each([
    ["npm", "off-npm", "offline"],
    ["pnpm", "auth-pnpm", "registry-auth"],
    ["yarn", "eng-yarn", "node-version"],
    ["pnpm", "nat-pnpm", "native-build"],
  ] as const)("%s failing (%s): the last step names the cause", async (pm, name, kind) => {
    const run = start(pm, rec(name), { FAKE_EXIT: "1" });
    const steps = await collect(run);
    const result = await run.result;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.exitCode).toBe(1);
    expect(result.cause.kind).toBe(kind);
    expect(steps[steps.length - 1]).toMatchObject({ phase: "failed", text: result.cause.what });
    expect(result.cause.fix.length).toBeGreaterThan(10);
    expect(result.log.length).toBe(rec(name).length);
  });

  it("treats pnpm's skipped build scripts as installed, with a warning", async () => {
    const run = start("pnpm", rec("ok-pnpm12"), { FAKE_EXIT: "1" });
    const result = await run.result;
    expect(result).toMatchObject({ ok: true, exitCode: 1, added: 4 });
    expect(result.ok && result.warnings.join(" ")).toMatch(/esbuild@0\.21\.5/);
    // Any other pnpm error next to it is a real failure.
    const failed = await start("pnpm", [...rec("ok-pnpm12"), " ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with frozen-lockfile"], { FAKE_EXIT: "1" }).result;
    expect(failed.ok).toBe(false);
  });

  it("leaves the project as installed, so needsInstall is false afterwards", async () => {
    // What Bun does: node_modules first, the lockfile last.
    mkdirSync(join(project, "node_modules"));
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(project, "node_modules"), old, old);
    writeFileSync(join(project, "bun.lock"), "{}");
    expect(needsInstall(project)).toBe(true);
    expect((await start("bun", rec("ok-bun")).result).ok).toBe(true);
    expect(needsInstall(project)).toBe(false);
    // A failed install changes nothing about that.
    utimesSync(join(project, "node_modules"), old, old);
    expect((await start("bun", rec("off-bun"), { FAKE_EXIT: "1" }).result).ok).toBe(false);
    expect(needsInstall(project)).toBe(true);
  });

  it("puts the project's lockfile back, and installs past packages that disagree on their peers", async () => {
    // npm as it behaves: it rewrites the lockfile its own way, and refuses until told to let the peers be.
    writeFileSync(
      join(bin, "npm"),
      `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_PIDS, process.pid + "\\n");
fs.writeFileSync("package-lock.json", "npm's own");
if (process.argv.includes("--force")) fs.mkdirSync("node_modules");
else { console.error("npm error code ERESOLVE"); process.exitCode = 1; }
`,
    );
    writeFileSync(join(project, "package-lock.json"), "the team's");
    const result = await start("npm", []).result;
    expect(result).toMatchObject({ ok: true, exitCode: 0 });
    expect(pids()).toHaveLength(2);
    expect(readFileSync(join(project, "package-lock.json"), "utf8")).toBe("the team's");
    expect(needsInstall(project)).toBe(false);
  });

  it("stops an install that prints nothing any more, with its whole process tree", async () => {
    const run = start("yarn", rec("ok-yarn1").slice(0, 4), { FAKE_HANG: "1" }, { idleTimeoutMs: 3000 }); // long enough for the fake to start on a busy machine
    const result = await run.result;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.cause.kind).toBe("timeout");
    expect(result.cause.what).toMatch(/stopped responding/);
    expect(result.exitCode).toBeNull();
    expect(pids().length).toBe(2); // the manager and its child; the afterEach checks both are gone
    expect(run.steps().at(-1)?.phase).toBe("failed");
  });

  it("stops an install that takes too long", async () => {
    const result = await start("npm", ["npm info using npm@10.9.9"], { FAKE_HANG: "1" }, { timeoutMs: 400 }).result;
    expect(result).toMatchObject({ ok: false, cause: { kind: "timeout" } });
    expect(!result.ok && result.cause.what).toMatch(/took longer/);
  });

  it("can be cancelled, and a waiting reader is released", async () => {
    const run = start("pnpm", rec("ok-pnpm9").slice(0, 2), { FAKE_HANG: "1" });
    const reading = collect(run);
    while (run.log().length < 2) await new Promise((r) => setTimeout(r, 20));
    const result = await run.cancel();
    expect(result).toMatchObject({ ok: false, cause: { kind: "cancelled" } });
    expect((await reading).at(-1)?.phase).toBe("failed");
    expect(await run.cancel()).toBe(result); // again is harmless
  });

  it("reports a manager that is not there", async () => {
    rmSync(join(bin, "bun"));
    const run = start("bun", []);
    const result = await run.result;
    expect(result).toMatchObject({ ok: false, cause: { kind: "manager-missing" }, exitCode: null });
    expect(!result.ok && result.cause.what).toMatch(/Bun could not be started/);
    expect((await collect(run)).at(-1)?.phase).toBe("failed");
  });

  it("runs the executable it is given, blanks secrets in the log and caps its length", async () => {
    const secret = "npm_" + "Zz9y".repeat(9);
    const lines = [...Array.from({ length: 30 }, (_, i) => `line ${i}`), `npm error //registry.acme.dev/:_authToken=${secret}`];
    rmSync(join(bin, "npm"));
    const elsewhere = join(tmp, "tools", "npm");
    mkdirSync(join(tmp, "tools"));
    writeFileSync(elsewhere, FAKE_PM);
    chmodSync(elsewhere, 0o755);
    // One stream, so the order of the lines is the order they were written in: the cap keeps exactly the
    // newest ten, whatever the machine's load (with two pipes the token line could arrive early and be cut).
    const result = await start("npm", lines, { FAKE_ONE_STREAM: "1" }, { bin: elsewhere, maxLogLines: 10, args: ["install", "--foo"] }).result;
    expect(result.ok).toBe(true);
    expect(result.log).toEqual([...Array.from({ length: 9 }, (_, i) => `line ${i + 21}`), "npm error //registry.acme.dev/:_authToken=***"]);
    expect(result.log.join("\n")).not.toContain(secret);
    expect(invoked().args).toEqual(["install", "--foo"]);
  });

  it("blanks secrets and caps the log on both streams, in whatever order their lines arrive", async () => {
    // Every line carries a token and every third goes to stderr: whichever lines survive the cap, each
    // of them was blanked, and the log is still exactly the cap long.
    const secret = "npm_" + "Qq7w".repeat(9);
    const lines = Array.from({ length: 31 }, (_, i) => `npm error ${i} //registry.acme.dev/:_authToken=${secret}`);
    const result = await start("npm", lines, {}, { maxLogLines: 10 }).result;
    expect(result.ok).toBe(true);
    expect(result.log.length).toBe(10);
    expect(result.log.join("\n")).not.toContain(secret);
    for (const line of result.log) expect(line).toMatch(/^npm error \d+ \/\/registry\.acme\.dev\/:_authToken=\*\*\*$/);
  });
});

describe("npm 11 install scripts (#1469)", () => {
  // Recorded from npm 11.19.1 (the desktop app's), `npm install --strict-allow-scripts` on a Vite project.
  const strict = [
    "npm error code ESTRICTALLOWSCRIPTS",
    "npm error --strict-allow-scripts: 2 package(s) have install scripts not covered by allowScripts:",
    "npm error   esbuild@0.28.2 (install: (install scripts present))",
    "npm error   fsevents@2.3.3 (install: (install scripts present))",
    "npm error Approve them with `npm install-scripts approve`, deny them with `npm install-scripts deny`, or bypass this check with `--dangerously-allow-all-scripts`.",
  ];

  it("a project that turned strict-allow-scripts on: names the packages and leaves the approval to the team", () => {
    const cause = diagnoseInstallFailure({ log: strict, exitCode: 1, pm: "npm" });
    expect(cause.kind).toBe("scripts-not-approved");
    expect(cause.what).toContain("esbuild, fsevents");
    expect(cause.fix).toContain("npm install-scripts approve");
    expect(cause.packageName).toBe("esbuild");
  });

  it("the default, which runs the scripts and warns, is not a failure", () => {
    const warned = [
      "npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:",
      "npm warn install-scripts   esbuild@0.28.2 (postinstall: node install.js)",
      "added 13 packages in 5s",
    ];
    const state = newInstallProgress();
    for (const line of warned) parseInstallLine("npm", line, state);
    expect(state.added).toBe(13);
  });
});

describe.skipIf(process.platform === "win32")("an install that installed nothing (QA of #1659)", () => {
  it("fails loudly when the manager exits 0 but there is no node_modules", async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-install-none-")));
    try {
      const bin = join(tmp, "pnpm");
      // What a broken or stand-in manager does: says it worked, installs nothing.
      writeFileSync(bin, "#!/bin/sh\necho 'Packages: +3'\necho 'Done in 1s'\nexit 0\n");
      chmodSync(bin, 0o755);
      writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "app", private: true, dependencies: { "is-odd": "^3.0.1" } }));
      const result = await runInstall({ dir: tmp, pm: "pnpm", bin }).result;
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.cause.kind).toBe("nothing-installed");
      expect(result.cause.what).toContain("pnpm said it finished");
      expect(result.cause.evidence.join("\n")).toContain(bin);
      // With node_modules there, the same exit is a success; a project that names no packages needs none.
      mkdirSync(join(tmp, "node_modules"));
      expect((await runInstall({ dir: tmp, pm: "pnpm", bin }).result).ok).toBe(true);
      expect(packagesPresent(join(tmp, "nowhere"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
