// The desktop release (#7): what package-macos.mjs runs for each signing level, the extra Tauri configs
// build-windows.mjs passes through, and the release workflow's triggers, runners and secret-gated steps.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no declarations
import * as mac from "../scripts/package-macos.mjs";
// @ts-expect-error: a plain .mjs script, no declarations
import * as win from "../scripts/build-windows.mjs";

type Step = [string, string[]];
const APP = "/b/Inspa.app";
const DMG = "/o/Inspa-1.2.3-macos-arm64.dmg";
const STAGING = "/t/stage";
const ENT = "/e/entitlements.plist";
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
      `hdiutil create -volname Inspa -srcfolder ${STAGING} -ov -format UDZO ${DMG}`,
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

  it("builds with the Cloud bundle key from the Actions variable and checks it reached the app (#1541)", () => {
    // Job-level, so the build and anything Tauri builds again see it; a variable (a public key), never a secret.
    const build = yml.slice(yml.indexOf("  build:\n"), yml.indexOf("    steps:\n"));
    expect(build).toContain("      VITE_INSPA_CLOUD_PUBLIC_KEY: ${{ vars.VITE_INSPA_CLOUD_PUBLIC_KEY }}\n");
    expect(yml).not.toMatch(/secrets\.VITE_/);
    expect(yml.slice(0, yml.indexOf("name: release"))).toContain("VITE_INSPA_CLOUD_PUBLIC_KEY");
    // The check runs right after the build, before anything is bundled, on every leg (plain node: no shell needed).
    const after = yml.slice(yml.indexOf("      - run: npm run build\n"));
    expect(after.indexOf("- name: Cloud bundle key\n")).toBeGreaterThan(0);
    expect(after.indexOf("- name: Cloud bundle key\n")).toBeLessThan(after.indexOf("node apps/desktop/scripts/bundle-runtime.mjs"));
    const step = after.slice(after.indexOf("- name: Cloud bundle key\n"), after.indexOf("\n      - ", after.indexOf("- name: Cloud bundle key\n")));
    expect(step).not.toContain("if:");
    expect(step).toContain("run: node apps/desktop/scripts/check-cloud-key.mjs packages/ui/dist");
  });
});
