/**
 * Load perf: every screen on the Inspa canvas is its own page of the app. The overlay is served as one module per page
 * (the bundle @inspa/overlay's scripts/build-dist.mjs makes) instead of ~90, and the dev server transforms the app and the overlay as it
 * starts (`server.warmup`), so the first screens do not each wait for it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergeConfig, normalizePath, type ConfigEnv, type UserConfig } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import inspa, { OVERLAY_BUNDLE, overlayModule, warmupFiles } from "../src/index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const configOf = (env: ConfigEnv): UserConfig | null | void => {
  const hook = inspa().config;
  const fn = typeof hook === "function" ? hook : hook?.handler;
  return fn?.call({} as never, {}, env) as UserConfig | null | void;
};

describe("overlayModule", () => {
  it("is the one-module bundle when the build made it, else the client's own module", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-overlay-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, "overlay"));
    const client = path.join(dir, "overlay", "client.js");
    writeFileSync(client, "export function installOverlay() {}\n");
    expect(overlayModule(client)).toBe(client);
    writeFileSync(path.join(dir, "overlay", OVERLAY_BUNDLE), "export function installOverlay() {}\n");
    expect(overlayModule(client)).toBe(path.join(dir, "overlay", OVERLAY_BUNDLE));
    // The TypeScript source (tests, a workspace without a build) has no bundle.
    expect(overlayModule(client.replace(/\.js$/, ".ts"))).toBe(client.replace(/\.js$/, ".ts"));
  });
});

describe("the built bundle", () => {
  // Built by @inspa/overlay (#140), next to its client.js.
  const bundle = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "overlay", "dist", OVERLAY_BUNDLE);
  it.runIf(existsSync(bundle))("is one self-contained module that installs the overlay", () => {
    const code = readFileSync(bundle, "utf8");
    expect(code).not.toMatch(/(^|[;}\s])import\s*[{*\w"']/);
    expect(code).not.toMatch(/\bimport\(/);
    expect(code).toMatch(/export\s*\{[^}]*\binstallOverlay\b/);
  });
});

describe("the dev server's warmup", () => {
  it("transforms the app's page and the overlay as the dev server starts, beside the project's own list", () => {
    const own = configOf({ command: "serve", mode: "development" });
    expect(own?.server?.warmup?.clientFiles).toEqual(warmupFiles());
    expect(warmupFiles("C:\\x\\overlay\\client.bundle.js")).toEqual(["./index.html", normalizePath("C:\\x\\overlay\\client.bundle.js")]);
    const merged = mergeConfig({ server: { warmup: { clientFiles: ["./src/main.tsx"] } } }, own ?? {});
    expect(merged.server.warmup.clientFiles).toEqual(["./src/main.tsx", ...warmupFiles()]);
  });

  it("is not asked for in a build", () => {
    expect(configOf({ command: "build", mode: "production" })).toBeUndefined();
  });
});
