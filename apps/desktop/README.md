# Inspa desktop shell

A Tauri 2 window around `inspa desktop` (spike #1462, shell #1466), for macOS and Windows.
Decisions, measurements and the plan for #1466, #1467, #1468 and #1486 are in the desktop-shell decision record.

There is no `package.json` here on purpose: `apps/*` is an npm workspace glob, and a package here would change the root lockfile.

## Tools

- Rust (rustup), `export PATH=/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH` on the founder's Mac.
- Tauri CLI 2.12.4, from cargo, not npm: `cargo install tauri-cli --version 2.12.4 --locked`.

## Run it from the repo (no bundled runtime)

```sh
cd product && npm ci && npm run build          # the CLI and UI the shell starts
cd apps/desktop/src-tauri && cargo run -j 2    # debug build: system `node`, repo CLI
```

A debug build falls back to `node` on PATH and `packages/cli/bin/inspa.js`; `INSPA_DESKTOP_NODE` and `INSPA_DESKTOP_CLI` override both.

## Build the app with its own Node

```sh
cd product
node apps/desktop/scripts/bundle-runtime.mjs   # writes src-tauri/resources/{runtime,app,sample,macho.txt}
cd apps/desktop/src-tauri
CARGO_BUILD_JOBS=2 cargo tauri build --bundles app --config tauri.bundle.json
codesign --force --deep -s - target/release/bundle/macos/Inspa.app   # ad-hoc, runs on this Mac only
open target/release/bundle/macos/Inspa.app
```

What `bundle-runtime.mjs` guarantees (#1468; tests: `npx vitest run apps/desktop/test/bundle-runtime.test.ts`):

- **Pinned Node.**
  The tarball's SHA-256 must equal the one in `runtime.lock.json`; downloads are https (plain http only from loopback, for the tests).
- **Atomic.**
  Everything is built in `*.partial` and renamed only after every check passed;
  a failed download, a wrong checksum, a failed install or a blown budget leaves the previous output as it was.
  Ctrl-C or SIGTERM removes the partial output and the temporary folder, and the next run removes what a killed run left.
- **No agent executables.**
  `--omit=optional` keeps the Claude Code and Codex binaries out, and the script fails if an `@anthropic-ai/claude-agent-sdk-*` or `@openai/codex-*` platform package got in;
  source maps and `.d.ts` files are removed.
- **Only what runs.**
  `slim-app.mjs` packs the CLI and the packages it uses into a few files, and keeps of every other package only the files something can reach (80 to 32 MiB, 6,200 to 1,000 files).
  A file Node opens by its path (a route, an MCP tool, a worker) must be in its `ENTRIES`; a file the code reads must be in `KEPT`.
  The home screen starts without loading the TypeScript compiler: a module of ours may use `ts` inside functions only, not on its top level.
  On a Mac, `node` is stripped of its debug names (24 MB) and signed again.
  To run the browser tests against a packed app: `INSPA_CLI_BIN=<out>/app/node_modules/inspa/bin/inspa.js npx playwright test`.
- **Inventory and budget.**
  `resources/macho.txt` lists every Mach-O file (what #1486 signs: today only `runtime/bin/node`), and any Mach-O other than `runtime/bin/node` fails the build, whatever package it came in;
  sizes are printed per folder and the script fails over 165 MiB for `runtime/`, `app/` and `sample/` together.
- **The sample app, source only.**
  `resources/sample/` holds examples/ledgerly's source as a template (no tests, dependencies pinned to the lockfile's versions), `setup.mjs` and `sample.json` (#1396, ON-5; `scripts/sample.mjs`).
  By the founder's call on #1396 its run dependencies (40-45 MiB, mostly Vite's native bundler) are not shipped: on first use `setup.mjs --to <folder>` copies the template to a folder the user can write to, installs them there with the bundled npm (network, once), copies `@inspa/vite-plugin` in from `app/`, and prints its progress as JSON lines.
  The shell passes the folder to the launcher as `INSPA_DESKTOP_SAMPLE`. `--no-sample` leaves it out.
- **Checked outside the repo.**
  The result is copied to a temp folder and `node`, `npm`, `npx`, `corepack` and `inspa --version` run there under `env -i PATH=/usr/bin:/bin`, and the launcher must start and serve the home screen (inside the repo, Node would find a missing package in `product/node_modules`).
  There the sample is set up and started with only the runtime on PATH, and its page and `/api/invoices` must answer (`apps/desktop/test/sample.test.ts` does the same on every CI run, from this repo's packages).
- **Targets.**
  `--target aarch64-apple-darwin` (the default on Apple silicon) or `x86_64-apple-darwin` (built on any Mac; checked only on an Intel one).
  `x86_64-pc-windows-msvc` (the default on Windows) is the next section.

## Build the Windows app

One command, on Windows, from `product/`:

```sh
node apps/desktop/scripts/build-windows.mjs                  # version: the CLI's (packages/cli/package.json)
node apps/desktop/scripts/build-windows.mjs --version 0.3.0  # or the release's
```

It runs `bundle-runtime.mjs` for `x86_64-pc-windows-msvc`, then `cargo tauri build --bundles nsis`, and prints the installer's path, size and SHA-256:
`src-tauri/target/release/bundle/nsis/Inspa_<version>_x64-setup.exe`.
The installer is for the current user (no administrator prompt) and the app needs no Node on the machine.
`--no-bundle` reuses `src-tauri/resources/` (after a change to the Rust shell only); `--no-build` reuses the packages' `dist/`.

Once per machine:
Rust (`winget install Rustlang.Rustup`, the MSVC toolchain), Visual Studio's C++ build tools, and `cargo install tauri-cli --version 2.12.4 --locked`.
Tauri downloads NSIS itself the first time.
WebView2 is part of Windows 11; the installer fetches it on a Windows 10 without it.

What differs from macOS:

- **Runtime layout.**
  Node's Windows .zip has no `bin/`:
  `resources/runtime/` holds `node.exe`, Node's own `npm.cmd`, `npx.cmd` and `corepack.cmd`, and `node_modules/{npm,corepack}`.
  The inventory is `resources/pe.txt` (every PE file; only `runtime/node.exe` is allowed), and the check outside the repo runs with only `System32` on PATH.
- **Who owns which process.**
  Windows has no process groups or SIGTERM, so the records and the sweep below do nothing there.
  The shell puts the launcher in a Job Object (`src/winjob.rs`):
  everything the launcher starts is born in the job, the job is ended when the launcher exits or the quit deadline passes, and the kernel ends it when the shell dies for any reason.
  Quitting closes the launcher's lifeline rather than signalling it, so sessions and dev servers are ended, not asked to stop.
- **Not signed.**
  The installer and `inspa-desktop.exe` are not code-signed: SmartScreen warns on first run.
- **Run it from the repo** as on macOS (`cargo run` in `src-tauri`, system `node`, repo CLI).
  `%TEMP%`-style logging: the shell writes its log to stderr, so start it from a terminal with `2> inspa.log` to keep one.

Bump the pinned Node with `node apps/desktop/scripts/update-runtime.mjs` (newest release of the pinned major) or `update-runtime.mjs 24.23.0`:
it reads `SHASUMS256.txt` from nodejs.org over HTTPS, downloads both macOS tarballs and checks them against it, then rewrites the lock (`--dry-run` writes nothing).
It accepts only `x.y.z` versions and exact tarball names, and refuses a version lower than the pin unless `--allow-downgrade` is passed.
The signature file `SHASUMS256.txt.sig` is not checked (ADR, Runtime).
Then rebuild with `bundle-runtime.mjs`, which checks the result outside the repo.

The official `node` carries the `com.apple.security.get-task-allow` entitlement, which notarization rejects:
the signed build (#1486) must re-sign every file in `macho.txt` with our identity, the hardened runtime and `src-tauri/entitlements.plist` (ADR, Signed and notarized builds).

`src-tauri/target/` and `src-tauri/resources/` are generated and ignored; delete `target/` when done (several GB).

## Release builds

`git tag v0.4.0 && git push origin v0.4.0` runs `.github/workflows/release.yml`:
it builds `Inspa-<version>-macos-arm64.dmg`, `Inspa-<version>-macos-x64.dmg` (cross-compiled on Apple silicon) and `Inspa-<version>-windows-x64-setup.exe`,
and attaches them with `SHA256SUMS` to a draft GitHub release, which a maintainer publishes.
A manual run (`workflow_dispatch`, a version) builds the same files as workflow artifacts and makes no release.

The Mac disk image comes from `scripts/package-macos.mjs`, which signs the app before it makes the image (tests: `npx vitest run apps/desktop/test/release.test.ts`):
ad-hoc without a certificate; with one, every file in `macho.txt` and then the app with the hardened runtime and `src-tauri/entitlements.plist`, then the image; with an App Store Connect key, the image is notarized and stapled.
On Windows, a certificate makes the workflow write `src-tauri/tauri.sign.json` (its thumbprint), which `build-windows.mjs --config tauri.sign.json` hands to Tauri to sign the app and the installer.
Each switches on only when its secrets exist; the list is at the top of `release.yml`. Without them the run warns and still releases unsigned builds.

### Icons and installer pictures

`node apps/desktop/scripts/brand-images.mjs` draws them from the logo files in `brand/`: the app icons in `src-tauri/icons/`, and in `src-tauri/installer/` the Windows installer's header and side pictures and the background of the Mac disk image's window.
Run it after a change to `brand/` and commit the results; the builds only read them.

**The disk image's window.**
`src-tauri/installer/dmg.DS_Store` is the Finder's record of that window: its size, its background (`.background.tiff`) and where the app and the Applications link sit.
It holds the volume name (`Inspa`) and the positions in `DMG` in `brand-images.mjs`.
To change any of them, make an image with the same contents on a Mac with [dmgbuild](https://pypi.org/project/dmgbuild/) and copy the `.DS_Store` out of it.

## Auto-update

A released app checks `https://github.com/bradtestingorganization/inspa/releases/latest/download/latest.json` (`plugins.updater` in `tauri.conf.json`) about 8 s after launch, and again from **Inspa › Check for Updates…** (macOS).
It never installs silently: it offers the update (Install / Later), downloads it, verifies its signature against the public key built into the app, installs it, and asks before restarting (`src/updater.rs`).
On Windows the installer must replace the running app, so Install stops what Inspa runs, and the installer opens Inspa again.
The page gets no updater permission; the shell drives it from Rust.
It is told one thing: that an update is ready (the editor's SF-6 banner "An update is ready", #1076). After **Later** on the offer, or **Later** on the restart once installed, the shell evaluates `window.__INSPA_UPDATE_READY__ = true; window.dispatchEvent(new Event("inspa:update-ready"))` in the window, again after every page load while it holds, and `false` with the same event when Install is chosen or a check finds nothing new (`src/update_ready.rs`, `cargo test update_ready`; the page side is `packages/ui/src/editor2/hostUpdate.ts`).
`releases/latest` skips drafts, so an update reaches apps only once a maintainer publishes the release.

The updater is **on only when the build carries a public key** and its version is a release (x.y.z, not 0.0.0); otherwise it is off without a word: no check, no dialog, one `[shell] updater off: …` log line (`src/update_config.rs`, `cargo test update_config`).
The committed config has `"pubkey": ""`, so no key material is in the repo. The key comes from `plugins.updater.pubkey` in a config merged at build time, or else from `INSPA_UPDATER_PUBKEY` in the environment when the shell is compiled.

**The key** (once, by a maintainer; the same human step as the signing certificates):

```sh
cargo tauri signer generate -w ~/.tauri/inspa-updater.key   # prints the public key; asks for an optional password
```

Add these to the repository's (or the `release` environment's) Actions secrets:

| Secret | Value |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | the text of `~/.tauri/inspa-updater.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | its password (leave the secret out if it has none) |
| `TAURI_UPDATER_PUBKEY` | the text of `~/.tauri/inspa-updater.key.pub` |

With them, `release.yml` writes `src-tauri/tauri.updater.json` (the public key only, git-ignored) and builds with it, archives each signed Mac app as `Inspa-<v>-macos-<arch>.app.tar.gz`, signs it and the Windows installer with `cargo tauri signer sign` (a `.sig` beside each), and the release job writes `latest.json` from them (`scripts/updater-manifest.mjs`, tests: `npx vitest run apps/desktop/test/updater-manifest.test.ts`).
Without them every build's job summary says auto-update was skipped, and the release has no `latest.json`. Keep the private key: losing it means installed apps can no longer verify an update, and their users must reinstall by hand.

**Test against a local `latest.json`**: build a lower version that trusts your test key and a loopback endpoint, then serve a higher one.

```sh
cargo tauri signer generate -w /tmp/upd.key --ci -p ''                 # a throwaway key, no password
cd apps/desktop/src-tauri
node -e 'const k=require("fs").readFileSync("/tmp/upd.key.pub","utf8").trim(); require("fs").writeFileSync("/tmp/upd.json", JSON.stringify({version:"0.0.1", plugins:{updater:{pubkey:k, endpoints:["http://127.0.0.1:8123/latest.json"], dangerousInsecureTransportProtocol:true}}}))'
cargo tauri build --bundles app --config tauri.bundle.json --config /tmp/upd.json   # the app to update; install it
# build 0.0.2 the same way, then: tar -czf Inspa.app.tar.gz -C target/release/bundle/macos Inspa.app
TAURI_SIGNING_PRIVATE_KEY=/tmp/upd.key cargo tauri signer sign -p '' Inspa.app.tar.gz
# write latest.json with "version": "0.0.2" and platforms.darwin-aarch64 = { url: "http://127.0.0.1:8123/Inspa.app.tar.gz", signature: <Inspa.app.tar.gz.sig> }
python3 -m http.server 8123 --bind 127.0.0.1                            # in that folder; open the 0.0.1 app
```

In that 0.0.1 app, choose **Later**: the editor shows "An update is ready" at the top, and still does after a reload.

Plain http is accepted only for loopback and only with `dangerousInsecureTransportProtocol`; a released build's endpoint is https.

## Who owns which process

Nothing the app starts may outlive it, whatever dies first (#1466):

- **The shell quits** (Cmd-Q, the last window, an AppleEvent):
  the exit is held, the window hidden, the launcher gets SIGTERM (its own path that stops every session and dev server), and the shell waits for it on a background thread.
  At 12 s it SIGKILLs the launcher's group; either way it then sweeps the run's folder (below) and exits.
  A second Cmd-Q skips to the kill.
  For a system quit (Cmd-Q, the Dock, an AppleEvent, logout, restart, shutdown) the shell answers `applicationShouldTerminate:` with `NSTerminateLater` and replies YES once it has stopped (`src/quit_hook.rs`),
  so the quit succeeds and a logout waits for Inspa instead of being cancelled;
  a 14.5 s backstop replies regardless.
- **The shell is killed**: the launcher's stdin is a pipe the shell holds;
  the kernel closes it, and `src/watch-parent.mjs` sends the launcher SIGTERM.
- **The launcher is killed or crashes**: the shell's watcher notices within 100 ms, sweeps, and shows "Inspa stopped" with Restart and Quit.
  Each project session also holds a stdin pipe from the launcher (`packages/cli/src/launcher/owned.ts`) and stops itself, with its dev server, when it closes.
- **Records and the sweep** (`src/procs.rs`):
  the shell gives the launcher `INSPA_PROC_DIR=<app data>/runs/<run id>/` and `INSPA_RUN_ID=<run id>` (128 random bits), which everything started under the app inherits;
  every process group it starts (launcher, session, dev server, install, clone) is recorded there with the time window of its spawn.
  A process is signalled only when it is proven to be the app's:
  the kernel shows `INSPA_RUN_ID=<this run>` in its environment (`KERN_PROCARGS2`), and a recorded leader also started inside its window.
  A proven live leader's group is signalled as a group; a group whose leader is gone only member by member, each proven by itself.
  Never by name, never by age.
  Apple's own binaries (`/bin/sh`, `/bin/sleep`) show no environment:
  they are stopped only inside a proven leader's group, and otherwise left running and listed ("These may still be running") rather than guessed at.
  At the next start the shell sweeps the folders of earlier runs whose shell is gone, from the same boot and under 3 days old;
  any other folder, or a malformed record, is deleted unread.

## Tests

```sh
cd product/apps/desktop/src-tauri && cargo test -j 2 --lib   # lifecycle, records and sweep, a fake launcher in every death order (needs node on PATH)
cd product && npx vitest run packages/cli/src/launcher/owned.test.ts packages/core/src/devserver-record.test.ts
```

`test/death-orders.sh` runs the built app in every death order and lists processes and ports before and after.
Build it with the `smoke` feature, copy `Inspa.app` and a Vite project (with its `node_modules`) out of the repo, then:

```sh
CARGO_BUILD_JOBS=2 cargo tauri build --bundles app --config tauri.bundle.json --features smoke
cp -R target/release/bundle/macos/Inspa.app /tmp/x/ && product/apps/desktop/test/death-orders.sh /tmp/x/Inspa.app /tmp/x/vite-project
```

Orders:
`quit`, `shell-kill9`, `launcher-kill9`, `launcher-crash`, `all-kill9` (the next start cleans up), `second-launch` (single instance).

## The inspa:// link

`inspa://open?v=1&host=github.com&owner=…&repo=…&pr=…&branch=…&sha=…&ws=…` (Open in Inspa, #1669) opens the app on that pull request's confirmation in the launcher;
the rules are in `src/deep_link.rs` and the ADR (Security posture).
The scheme is registered by the built app (macOS: when `Inspa.app` is opened or copied to Applications; `lsregister -f Inspa.app` registers a copy by hand).

Smoke build (`--features smoke`):
a launcher page opened by a link logs `[smoke] pull-confirm: {...}` (what the confirmation says and which button has focus);
with `INSPA_SMOKE_PULL=open` it then presses Open, and the editor page logs as usual.
`INSPA_SMOKE_MODE=pull` keeps the plain launcher page idle, so a link can be sent to the running app:

```sh
open -a /tmp/x/Inspa.app --env INSPA_SMOKE_MODE=pull --env INSPA_SMOKE_CLOSE=stay 'inspa://open?v=1&host=github.com&owner=acme&repo=site&pr=12'   # while closed
open -a /tmp/x/Inspa.app 'inspa://open?v=1&host=github.com&owner=acme&repo=site&pr=12'                                                              # while open
```

Name your copy with `open -a`:
a bare `open inspa://…` goes to whichever `Inspa.app` Launch Services picked, which may be another checkout's.

What Inspa Cloud's "Open in Inspa" makes and what the parser accepts are one list, `src-tauri/tests/open-links.json`:
`cloud/test/open-in-inspa-contract.test.ts` writes its Cloud links from the real builder (`cloud/src/pages/open-in-inspa.ts`) and fails when the file is out of date (`INSPA_UPDATE_OPEN_LINKS=1 npx vitest run cloud/test/open-in-inspa-contract.test.ts` rewrites it);
`deep_link.rs` `tests::contract` checks that each is accepted with the same values, and that what Cloud leaves out and every hostile link in the file is refused.

The parser uses only `std`, `url` and (in its tests) `serde_json`, so its tests run where Tauri cannot be built (Linux without GTK/WebKit), in a throwaway crate, from `src-tauri`:

```sh
d=$(mktemp -d) && mkdir $d/src && printf '[package]\nname = "deep-link-tests"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nurl = "=2.5.8"\nserde_json = "=1.0.154"\n' > $d/Cargo.toml \
  && echo "#[path = \"$PWD/src/deep_link.rs\"] pub mod deep_link;" > $d/src/lib.rs && cargo test -j 2 --manifest-path $d/Cargo.toml; rm -rf $d
```

The two versions are the ones in `Cargo.lock`; on a Mac, `cargo test -j 2 --lib deep_link` runs the same tests in the app's crate.

## Notifications

SF-9 (master doc › E12 Surfaces, #961): when a run lands or needs the person while Inspa is in the background, the editor asks the shell for a native notification.
From a page that is allowed to call it:

```js
window.__inspaNotificationClick = (tag) => { /* return to the place for this tag */ };
await window.__TAURI__.core.invoke("notify", { title: "Added the totals row", body: "See changes", tag: "inspa-landed-r1" });
// → resolves with nothing; rejects with a sentence when the note is refused or the system could not show it
```

- **What is shown** (`src/notify.rs`): the title and body on one line, cut to 120 and 400 characters; an empty title is refused.
  The tag is letters, digits and `-_.:/` only (at most 512 bytes); the same tag keeps its notification id, so where the system can, it replaces the earlier one instead of stacking a second.
- **A click** brings the window forward (show, unminimize, focus), then runs `window.__inspaNotificationClick(tag)` in the page, the tag as a JSON string, when the page has set that function.
  `tauri-plugin-notification` reports the click as far as the system does: on Windows only while the toast is on screen, not from the Action Center.
  The shell remembers the last 64 tags; a click on an older one only brings the window forward.
- **Who may call it.** Only the launcher's origin, like Check in Chrome (`allow-notify`, declared in `build.rs`).
- **The web API too.** `tauri-plugin-notification` replaces `window.Notification` in every page with its own. The launcher's origin gets the three commands that one needs (`notification:allow-is-permission-granted`, `-request-permission`, `-notify`), so an editor without the `notify` host command still gets a native notification through the web API; its click only brings the window forward. The plugin's listener and action commands are not granted.
- **Which system service.** macOS: `NSUserNotificationCenter` (notify-rust's default), posted as the app (`app.inspa.desktop`); a debug build (`cargo run`) posts as Terminal, so check clicks in a built app. Windows: a toast for the app. The page asks no permission: the plugin answers granted on desktop.

Its tests use only `std` and `serde_json`, so they run off a Mac too, in a throwaway crate, from `src-tauri`:

```sh
d=$(mktemp -d) && mkdir $d/src && printf '[package]\nname = "notify-tests"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nserde_json = "=1.0.154"\n' > $d/Cargo.toml \
  && echo "#[path = \"$PWD/src/notify.rs\"] pub mod notify;" > $d/src/lib.rs && cargo test -j 2 --manifest-path $d/Cargo.toml; rm -rf $d
```

## Check in Chrome

Frames on macOS are WebKit; `open_in_chrome` (#224) opens frames in the person's own Chrome so they can see them in Chromium.
From a page that is allowed to call it:

```js
await window.__TAURI__.core.invoke("open_in_chrome", { urls: ["http://127.0.0.1:5174/invoices"] });
// → { opened: "chrome" | "chromium" | "default-browser" | null, refused: [{ url, reason }] }
```

`opened` names what got the frames: Chrome, else Chromium, else the default browser (say "Chrome not found, opened in your default browser"); `null` means nothing was opened (every address was refused).
`refused` lists each address that was not opened with a sentence to show.

The rules (`src/chrome.rs`):

- **Only frames on this computer.** `http` or `https` on 127.0.0.0/8, `::1` or `localhost`, with no user name or password, and not the launcher's own port.
  `file:`, `javascript:`, `data:`, `chrome:`, any other host and anything that is not a URL are refused.
  The shell does not yet know each session's proxy ports (the launcher's JSON line has only `url`, `token`, `pid`), so any loopback port except the launcher's counts as a frame; narrowing it to the reported proxy ports needs the launcher to report them.
- **At most 12 per call.** More refuses the whole call.
- **No shell.** Each address is re-serialized by the `url` crate (so it starts with `http://` or `https://` and cannot be a flag) and passed as its own argv entry:
  macOS runs `/usr/bin/open -a <Google Chrome.app> <url>...` (Launch Services, so Chrome is not the app's child); Windows and Linux run the browser's executable with the addresses.
  The browser's environment loses `INSPA_RUN_ID` and `INSPA_PROC_DIR`, so the sweep never takes it for one of the app's processes.
- **Where it looks**, first found wins:
  macOS `/Applications/Google Chrome.app`, `~/Applications/Google Chrome.app`, then the same for `Chromium.app`;
  Windows `%ProgramFiles%`, `%ProgramFiles(x86)%`, `%LOCALAPPDATA%` + `Google\Chrome\Application\chrome.exe`, then `Chromium\Application\chrome.exe`;
  Linux `google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser` on `PATH` (absolute entries only).
- **Who may call it.** Only the launcher's origin: the same run-time capability as the folder dialog (`allow-open-in-chrome`, declared in `build.rs`, generated into `permissions/autogenerated/`).
  Because the app declares its commands, no other origin (the editor's session port, an app frame, a remote page) can reach it.
  The smoke build reports it on both pages: allowed on the launcher, refused on the editor.

Its tests use a fake file system and environment, so they run off a Mac too, in a throwaway crate, from `src-tauri`:

```sh
d=$(mktemp -d) && mkdir $d/src && printf '[package]\nname = "chrome-tests"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nurl = "=2.5.8"\n' > $d/Cargo.toml \
  && echo "#[path = \"$PWD/src/chrome.rs\"] pub mod chrome;" > $d/src/lib.rs && cargo test -j 2 --manifest-path $d/Cargo.toml; rm -rf $d
```

On a Mac, `cargo test --locked --lib chrome` runs the same tests in the app's crate; CI's `desktop` job runs `cargo test --locked`.

## Chromium frames on macOS

The shell stays on Tauri. Its frames on macOS are WebKit; Chromium-identical frames there come through Tauri's CEF runtime (the `tauri-runtime-cef` crate, which embeds the Chromium Embedded Framework) once it is stable.
Until then **Check in Chrome** (above) stays the pixel check on macOS, and Windows frames are already Chromium (WebView2).

**Who notices.** `scripts/desktop/cef-watch.mjs` asks crates.io (no token) for the newest non-prerelease, non-yanked `tauri-runtime-cef` and the Tauri major that version depends on. It says `stable: <version>` only when that major is the `tauri` major in `src-tauri/Cargo.toml`; otherwise `not stable yet` (with why), or `unknown` when crates.io can't be reached:

```sh
node scripts/desktop/cef-watch.mjs --dry-run
```

The weekly `cef-watch` workflow (`.github/workflows/cef-watch.yml`) runs it and, the first time it says stable, opens the issue "Tauri CEF runtime is stable: try Chromium frames on macOS" for the platform lane; after that it comments only when the version changes.

**What the switch involves**, in one PR when the watch fires:

- **The runtime feature.** Uncomment the `cef` feature in `src-tauri/Cargo.toml`, point it at Tauri's CEF runtime (the `tauri` crate's runtime feature plus the `tauri-runtime-cef` dependency, under the names that release documents), and build the macOS app with `--features cef`. The default build (Wry: WebKit on macOS, WebView2 on Windows) stays as it is until the CEF build passes the manual smoke below.
- **The Tauri major.** As of 29 Nov 2026 the crate exists only as prereleases (`3.0.0-alpha.7`), and those depend on `tauri` 3, while the shell is on `tauri` 2. A stable release for Tauri 3 only makes the watch say `not stable yet` with "needs tauri 3"; switching then also means moving the shell to Tauri 3, which is its own PR first.
- **Bundle size.** CEF ships a Chromium framework inside `Inspa.app`, so the download and the update archive grow by far more than the shell's own binary. Measure the `.dmg` and `Inspa.app.tar.gz` before and after, and say the numbers on the PR.
- **Signing and updates.** The CEF framework and its helper apps are signed and notarized with the app (Release builds, above); the auto-update archive carries them.
- **Check in Chrome stays** until CEF frames ship in a release; after that it is still the way to see a frame in the person's own browser.

## Manual smoke

What a script cannot do: WebKit opens a `target="_blank"` link only on a real click, and selecting in the editor needs the overlay's click.
With `INSPA_AGENT=fake` in the environment of a release build (`INSPA_AGENT=fake open Inspa.app` does not pass it; run `Inspa.app/Contents/MacOS/inspa-desktop` from a terminal):

1. Start the app; the launcher appears in the window.
2. Open a folder: the native folder dialog opens; pick a Vite project outside the repo (a copy of `product/examples/ledgerly`).
3. Go through the set-up steps; the window moves to the editor on another loopback port.
4. Click each link that leaves the app; each opens in the default browser and the window stays where it was:
   the "download git" link (set-up step "Git", shown when git is missing: run with `INSPA_GIT=/nonexistent`),
   the GitHub sign-in page (Open from GitHub, "Sign in with GitHub"), and the dev server's address on the project card.
5. In the editor, click an element in the app, then type a change in the prompt and send it:
   the fake agent edits the file and the app shows the change.
6. Start the app a second time: the first window comes to the front and no second launcher starts.
7. `kill -9` the launcher (`pgrep -f "desktop --port 0"`): "Inspa stopped" appears with Restart and Quit; Restart brings the launcher back;
   nothing from before is running.
8. Quit (Cmd-Q, or close the window): the window disappears at once, and `pgrep -fl inspa` prints nothing within 15 s.
9. Log out (or restart) with Inspa open and a project running:
   the logout is not interrupted, and after logging back in nothing from Inspa is running.
   Not scripted:
   `test/death-orders.sh` sends the quit event with the logout reason to Inspa alone (`logout-quit`), which is as close as a script gets without logging the user out.
