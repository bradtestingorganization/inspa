// The desktop updater's manifest (#129): latest.json lists each signed update bundle under its Tauri platform key,
// and the committed config carries the endpoint but never a key.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no declarations
import * as m from "../scripts/updater-manifest.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/updater-manifest.mjs", import.meta.url));
const ENDPOINT = "https://github.com/bradtestingorganization/inspa/releases/latest/download/latest.json";
// Signature text as `tauri signer sign` writes it, made here: no real signature in the repo.
const sig = (n: string) => Buffer.from(`untrusted comment: signature from tauri secret key\nsig-${n}\n`).toString("base64");
const ALL = {
  "Inspa-1.2.3-macos-arm64.app.tar.gz.sig": sig("arm"),
  "Inspa-1.2.3-macos-x64.app.tar.gz.sig": sig("x64"),
  "Inspa-1.2.3-windows-x64-setup.exe.sig": sig("win"),
};
const files = (sigs: Record<string, string>) => [...Object.keys(sigs), ...Object.keys(sigs).map((s) => s.slice(0, -4)), "Inspa-1.2.3-macos-arm64.dmg", "SHA256SUMS"];
const build = (sigs: Record<string, string>, extra: Partial<{ version: string; repo: string; tag: string }> = {}) =>
  m.manifest({ version: "1.2.3", repo: "o/inspa", tag: "v1.2.3", files: files(sigs), read: (n: string) => `${sigs[n]}\n`, pubDate: "2026-11-28T00:00:00.000Z", ...extra });

describe("updater manifest", () => {
  it("lists each platform's bundle with its release URL and signature", () => {
    expect(build(ALL)).toEqual({
      version: "1.2.3",
      notes: "Inspa 1.2.3",
      pub_date: "2026-11-28T00:00:00.000Z",
      platforms: {
        "darwin-aarch64": { signature: sig("arm"), url: "https://github.com/o/inspa/releases/download/v1.2.3/Inspa-1.2.3-macos-arm64.app.tar.gz" },
        "darwin-x86_64": { signature: sig("x64"), url: "https://github.com/o/inspa/releases/download/v1.2.3/Inspa-1.2.3-macos-x64.app.tar.gz" },
        "windows-x86_64": { signature: sig("win"), url: "https://github.com/o/inspa/releases/download/v1.2.3/Inspa-1.2.3-windows-x64-setup.exe" },
      },
    });
  });

  it("lists only the platforms that were built", () => {
    const only = { "Inspa-1.2.3-windows-x64-setup.exe.sig": sig("win") };
    expect(Object.keys(build(only).platforms)).toEqual(["windows-x86_64"]);
  });

  it("never lists an unsigned bundle, and refuses a run with nothing signed", () => {
    expect(() => m.manifest({ version: "1.2.3", repo: "o/inspa", tag: "v1.2.3", files: ["Inspa-1.2.3-windows-x64-setup.exe"], read: () => "" })).toThrow(/not signed/);
    expect(() => m.manifest({ version: "1.2.3", repo: "o/inspa", tag: "v1.2.3", files: ["Inspa-1.2.3-macos-arm64.dmg"], read: () => "" })).toThrow(/no update bundles/);
    expect(() => build({ "Inspa-1.2.3-macos-x64.app.tar.gz.sig": "  " })).toThrow(/empty/);
  });

  it("needs an x.y.z version and an owner/name repo", () => {
    expect(() => build(ALL, { version: "1.2" })).toThrow(/x\.y\.z/);
    expect(() => build(ALL, { repo: "inspa" })).toThrow(/owner\/name/);
  });

  it("runs as a script over a folder, as the release job does", () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-manifest-"));
    try {
      for (const [name, text] of Object.entries(ALL)) {
        writeFileSync(join(dir, name), text);
        writeFileSync(join(dir, name.slice(0, -4)), "bundle");
      }
      const r = spawnSync(process.execPath, [SCRIPT, "--dir", dir, "--version", "v1.2.3", "--repo", "o/inspa", "--tag", "v1.2.3"], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.version).toBe("1.2.3");
      expect(Object.keys(out.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "windows-x86_64"]);
      const bad = spawnSync(process.execPath, [SCRIPT, "--dir", dir, "--version", "1.2.3", "--repo", "o/inspa"], { encoding: "utf8" });
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("--tag");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("committed updater config", () => {
  const conf = JSON.parse(readFileSync(fileURLToPath(new URL("../src-tauri/tauri.conf.json", import.meta.url)), "utf8"));

  it("points at the latest release's latest.json and carries no key, so a build without the secret has no updater", () => {
    expect(conf.plugins.updater).toEqual({ pubkey: "", endpoints: [ENDPOINT] });
    expect(conf.bundle.createUpdaterArtifacts).toBeUndefined();
  });

  it("is not granted to the page: the shell drives the updater from Rust", () => {
    expect(conf.app.security.capabilities).toEqual([]);
    const lib = readFileSync(fileURLToPath(new URL("../src-tauri/src/lib.rs", import.meta.url)), "utf8");
    expect(lib).not.toMatch(/"updater:[a-z]/);
  });
});
