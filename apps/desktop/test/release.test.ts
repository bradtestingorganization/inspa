// The desktop release (#7): what package-macos.mjs runs for each signing level, the extra Tauri configs
// build-windows.mjs passes through, and the release workflow's triggers, runners and secret-gated steps.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no declarations
import * as mac from "../scripts/package-macos.mjs";
// @ts-expect-error: a plain .mjs script, no declarations
import * as images from "../scripts/brand-images.mjs";
// @ts-expect-error: a plain .mjs script, no declarations
import * as win from "../scripts/build-windows.mjs";

type Step = [string, string[]];
const APP = "/b/Inspa.app";
const DMG = "/o/Inspa-1.2.3-macos-arm64.dmg";
const STAGING = "/t/stage";
const ENT = "/e/entitlements.plist";
const TAURI = fileURLToPath(new URL("../src-tauri", import.meta.url));
const INSTALLER = `${TAURI}/installer`;
const NOTARY = { APPLE_API_KEY_ID: "KEYID", APPLE_API_ISSUER: "issuer", APPLE_API_KEY_PATH: "/k/key.p8" };

const opts = (extra: string[] = []) => mac.parseArgs(["--app", APP, "--out", DMG, "--entitlements", ENT, ...extra]);
const commands = (steps: Step[]) => steps.map(([cmd, args]) => `${cmd} ${args.join(" ")}`);

describe("package-macos plan", () => {
  it("without an identity: ad-hoc signs the app, then makes the image from it, and notarizes nothing", () => {
    const steps: Step[] = mac.plan(opts(), [], STAGING);
    expect(commands(steps)).toEqual([
      `codesign --force --deep --sign - ${APP}`,
      `codesign --verify --deep --strict --verbose=2 ${APP}`,
      `ditto ${APP} ${STAGING}/Inspa.app`,
      `ln -s /Applications ${STAGING}/Applications`,
      `tiffutil -cathidpicheck ${INSTALLER}/dmg-background.png ${INSTALLER}/dmg-background@2x.png -out ${STAGING}/.background.tiff`,
      `cp ${INSTALLER}/dmg.DS_Store ${STAGING}/.DS_Store`,
      `cp ${TAURI}/icons/icon.icns ${STAGING}/.VolumeIcon.icns`,
      `hdiutil create -volname Inspa -srcfolder ${STAGING} -ov -format UDRW ${STAGING}.rw.dmg`,
      `hdiutil attach ${STAGING}.rw.dmg -nobrowse -noautoopen -mountpoint ${STAGING}.mount`,
      `SetFile -a C ${STAGING}.mount`,
      `hdiutil detach ${STAGING}.mount -force`,
      `hdiutil convert ${STAGING}.rw.dmg -ov -format UDZO -o ${DMG}`,
    ]);
    expect(steps.some(([cmd]) => cmd === "xcrun")).toBe(false);
  });

  it('treats --identity "-" and an empty identity as ad-hoc', () => {
    expect(opts(["--identity", "-"]).identity).toBeUndefined();
    expect(mac.parseArgs(["--app", APP, "--out", DMG, "--identity", ""]).identity).toBeUndefined();
  });

  it("with an identity: signs each inventory entry inside out with the hardened runtime, then the app, then the image", () => {
    const id = "Developer ID Application: Example (TEAM123456)";
    const steps: Step[] = mac.plan(opts(["--identity", id]), ["runtime/bin/node"], STAGING);
    const sign = `codesign --force --options runtime --timestamp --entitlements ${ENT} --sign ${id}`;
    const c = commands(steps);
    expect(c[0]).toBe(`${sign} ${APP}/Contents/Resources/runtime/bin/node`);
    expect(c[1]).toBe(`${sign} ${APP}`);
    expect(c.indexOf(`${sign} ${APP}`)).toBeLessThan(c.findIndex((s) => s.startsWith("hdiutil")));
    expect(c).toContain(`codesign --force --timestamp --sign ${id} ${DMG}`);
    expect(c.some((s) => s.includes("--deep --sign"))).toBe(false);
    expect(steps.some(([cmd]) => cmd === "xcrun")).toBe(false);
  });

  it("--notarize submits the signed image, waits, and staples it last", () => {
    const steps: Step[] = mac.plan(opts(["--identity", "Developer ID Application: X", "--notarize"]), [], STAGING, NOTARY);
    const c = commands(steps);
    expect(c.slice(-3)).toEqual([
      `xcrun notarytool submit ${DMG} --key /k/key.p8 --key-id KEYID --issuer issuer --wait`,
      `xcrun stapler staple ${DMG}`,
      `xcrun stapler validate ${DMG}`,
    ]);
    expect(c.findIndex((s) => s.startsWith(`codesign --force --timestamp --sign`))).toBeLessThan(c.length - 3);
  });

  it("refuses to notarize without an identity or without the API key in the environment", () => {
    expect(() => opts(["--notarize"])).toThrow(/needs --identity/);
    const o = opts(["--identity", "Developer ID Application: X", "--notarize"]);
    expect(() => mac.plan(o, [], STAGING, { ...NOTARY, APPLE_API_ISSUER: "" })).toThrow(/APPLE_API_ISSUER/);
  });

  it("needs an .app and a .dmg", () => {
    expect(() => mac.parseArgs(["--out", DMG])).toThrow(/--app/);
    expect(() => mac.parseArgs(["--app", APP, "--out", "/o/x.zip"])).toThrow(/--out/);
    expect(() => mac.parseArgs(["--app", APP, "--out"])).toThrow(/needs a value/);
  });

  it("reads the inventory and refuses entries outside the resources", () => {
    expect(mac.readInventory("runtime/bin/node\n\n")).toEqual(["runtime/bin/node"]);
    expect(mac.readInventory("")).toEqual([]);
    for (const bad of ["../MacOS/inspa-desktop", "/usr/bin/true", "runtime/../../x"]) expect(() => mac.readInventory(bad)).toThrow(/outside/);
  });
});

// The pictures are drawn from brand/ by scripts/brand-images.mjs and committed; a missing or odd one fails only in a release.
describe("installer pictures", () => {
  const read = (file: string) => readFileSync(`${TAURI}/${file}`);
  const png = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];
  const bmp = (b: Buffer) => [b.toString("latin1", 0, 2), b.readInt32LE(18), b.readInt32LE(22), b.readUInt16LE(28)];

  it("gives the Windows installer its icon and page pictures, at the sizes NSIS wants", () => {
    const { nsis } = JSON.parse(read("tauri.windows.conf.json").toString()).bundle.windows;
    expect(bmp(read(nsis.headerImage))).toEqual(["BM", 150, 57, 24]);
    expect(bmp(read(nsis.sidebarImage))).toEqual(["BM", 164, 314, 24]);
    for (const icon of [nsis.installerIcon, nsis.uninstallerIcon]) expect(read(icon).readUInt16LE(2)).toBe(1);
  });

  it("names the Windows app Inspa.exe and takes an update from inspa-desktop.exe with it, so Windows shows the new icon", () => {
    const conf = JSON.parse(read("tauri.windows.conf.json").toString());
    expect(conf.mainBinaryName).toBe("Inspa");
    const hooks = read(conf.bundle.windows.nsis.installerHooks).toString();
    expect(hooks).toMatch(/!macro NSIS_HOOK_PREINSTALL\n\s+!insertmacro CheckIfAppIsRunning "\$INSTDIR\\inspa-desktop\.exe"/);
    expect(hooks).toMatch(/!macro NSIS_HOOK_POSTINSTALL\n[\s\S]*SetShortcutTarget "\$\{TASKBAR_PIN\}" "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe"/);
  });

  it("has the Mac window's background at both scales, and the record that lays it out", () => {
    expect(png(read("installer/dmg-background.png"))).toEqual([images.DMG.width, images.DMG.height]);
    expect(png(read("installer/dmg-background@2x.png"))).toEqual([images.DMG.width * 2, images.DMG.height * 2]);
    expect(read("installer/dmg.DS_Store").toString("latin1", 4, 8)).toBe("Bud1");
  });

  it("packs an .icns channel so that it unpacks to the same bytes", () => {
    const bytes = Uint8Array.from([...Array(300).fill(7), 1, 2, 2, 3, ...Array(200).keys(), 9, 9, 9, 4]);
    const packed = images.packChannel(bytes);
    const out: number[] = [];
    for (let i = 0; i < packed.length; ) {
      const n = packed[i++];
      if (n >= 128) for (let k = n - 125, v = packed[i++]; k > 0; k--) out.push(v);
      else for (let k = n + 1; k > 0; k--) out.push(packed[i++]);
    }
    expect(out).toEqual([...bytes]);
  });
});

describe("build-windows configs", () => {
  it("passes each --config after the resources and keeps the version last", () => {
    const o = win.parseArgs(["--version", "1.2.3", "--no-build", "--config", "tauri.sign.json"], "0.0.1");
    expect(o.configs).toEqual(["tauri.sign.json"]);
    expect(win.tauriBuildArgs(o)).toEqual([
      "tauri",
      "build",
      "--bundles",
      "nsis",
      "--config",
      "tauri.bundle.json",
      "--config",
      "tauri.sign.json",
      "--config",
      '{"version":"1.2.3"}',
      "--",
      "--locked",
    ]);
  });

  it("builds with only the resources config by default", () => {
    const o = win.parseArgs([], "0.0.1");
    expect(o.configs).toEqual([]);
    expect(win.tauriBuildArgs(o)).toEqual([
      "tauri",
      "build",
      "--bundles",
      "nsis",
      "--config",
      "tauri.bundle.json",
      "--config",
      '{"version":"0.0.1"}',
      "--",
      "--locked",
    ]);
    expect(() => win.parseArgs(["--config"], "0.0.1")).toThrow(/needs a file/);
  });
});

describe("release workflow", () => {
  const yml = readFileSync(fileURLToPath(new URL("../../../.github/workflows/release.yml", import.meta.url)), "utf8");

  it("runs on v* tags and drafts a release with the installers", () => {
    expect(yml).toMatch(/on:\n\s+push:\n\s+tags: \["v\*"\]/);
    expect(yml).toContain("gh release create");
    expect(yml).toContain("--draft");
    expect(yml).toMatch(/Inspa-\$VERSION-macos-\$\{\{ matrix\.arch \}\}\.dmg/);
    expect(yml).toContain("Inspa-$VERSION-windows-x64-setup.exe");
  });

  it("builds both Mac targets and Windows on runners GitHub still starts", () => {
    for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"]) expect(yml).toContain(`target: ${target}`);
    expect(yml).not.toMatch(/os: macos-1[34]\b/);
  });

  it("gates every signing step on its secrets and documents each secret it reads", () => {
    const secrets = [...new Set([...yml.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
    expect(secrets).toEqual([
      "APPLE_API_ISSUER",
      "APPLE_API_KEY",
      "APPLE_API_KEY_ID",
      "MACOS_CERTIFICATE",
      "MACOS_CERTIFICATE_PASSWORD",
      "MACOS_SIGNING_IDENTITY",
      "MCPB_SIGNING_CERT",
      "MCPB_SIGNING_KEY",
      "TAURI_SIGNING_PRIVATE_KEY",
      "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
      "TAURI_UPDATER_PUBKEY",
      "WINDOWS_CERTIFICATE",
      "WINDOWS_CERTIFICATE_PASSWORD",
    ]);
    const header = yml.slice(0, yml.indexOf("name: release"));
    for (const s of secrets) expect(header).toContain(s);
    for (const step of ["macOS signing certificate", "App Store Connect key", "Windows signing certificate", "Check the Windows signature", "Sign the .mcpb"]) {
      const at = yml.indexOf(`- name: ${step}`);
      expect(at, step).toBeGreaterThan(0);
      expect(yml.slice(at, yml.indexOf("\n", yml.indexOf("if:", at))), step).toMatch(/env\.(MAC_SIGN|WIN_SIGN|MCPB_SIGN) == 'true'/);
    }
  });

  it("signs inspa.mcpb only with both MCPB secrets, keeps the key in that step alone, and says when it is unsigned (#1479)", () => {
    expect(yml).toContain("MCPB_SIGN: ${{ secrets.MCPB_SIGNING_CERT != '' && secrets.MCPB_SIGNING_KEY != '' }}");
    const job = yml.slice(yml.indexOf("\n  claude:\n"), yml.indexOf("\n  release:\n"));
    expect(job.length, "claude job").toBeGreaterThan(0);
    const steps = job.split("\n      - ");
    const named = (name: string) => {
      const s = steps.find((x) => x.startsWith(`name: ${name}\n`));
      expect(s, name).toBeDefined();
      return s as string;
    };
    expect(named("mcpb unsigned")).toMatch(/if: env\.MCPB_SIGN != 'true'/);
    expect(named("mcpb unsigned")).toContain('>> "$GITHUB_STEP_SUMMARY"');
    expect(named("mcpb unsigned")).not.toContain("secrets.");
    const keySteps = yml.split("\n      - ").filter((s) => s.includes("MCPB_SIGNING_KEY: ${{"));
    expect(keySteps.map((s) => s.slice(s.indexOf("name: ") + 6, s.indexOf("\n")))).toEqual(["Sign the .mcpb"]);
    // The release attaches both Claude assets.
    expect(yml).toMatch(/needs: \[build, claude\]/);
    expect(named("Collect")).toContain("inspa-claude-plugin.zip");
    expect(named("Collect")).toContain("inspa.mcpb");
  });

  it("signs update bundles and writes latest.json only with the updater key, and says when it skipped (#129)", () => {
    const ifOf = (step: string) => {
      const at = yml.indexOf(`- name: ${step}\n`);
      expect(at, step).toBeGreaterThan(0);
      return yml.slice(at, yml.indexOf("\n", yml.indexOf("if:", at)));
    };
    expect(yml).toContain("UPDATER: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY != '' && secrets.TAURI_UPDATER_PUBKEY != '' }}");
    for (const step of ["Updater public key", "macOS update bundle", "Windows update signature"]) expect(ifOf(step), step).toMatch(/env\.UPDATER == 'true'/);
    expect(ifOf("Updater skipped")).toMatch(/env\.UPDATER != 'true'/);
    const skipped = yml.slice(yml.indexOf("- name: Updater skipped\n"), yml.indexOf("# ---- macOS"));
    expect(skipped).toContain("auto-update skipped");
    expect(skipped).toContain('>> "$GITHUB_STEP_SUMMARY"');
    // Only the public key reaches the build; the private key is in the environment of the two signing steps alone.
    const privateKeySteps = yml.split("\n      - ").filter((s) => s.includes("TAURI_SIGNING_PRIVATE_KEY: ${{"));
    expect(privateKeySteps.map((s) => s.slice(s.indexOf("name: ") + 6, s.indexOf("\n")))).toEqual(["macOS update bundle", "Windows update signature"]);
    expect(yml.match(/--config tauri\.updater\.json/g)?.length).toBe(2);
    expect(yml).toContain("updater-manifest.mjs --dir out");
  });

  it("runs only scripts that exist in the repo", () => {
    const scripts = [...new Set([...yml.matchAll(/node (?:src\/)?((?:apps\/desktop\/)?scripts\/[\w-]+\.mjs)/g)].map((m) => m[1]!))];
    expect(scripts).toContain("apps/desktop/scripts/bundle-runtime.mjs");
    const root = new URL("../../../", import.meta.url);
    expect(scripts.filter((s) => !existsSync(new URL(s, root)))).toEqual([]);
  });
});
