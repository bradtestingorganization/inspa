/**
 * #445 FR-17 "No secrets": a vite.config `envPrefix` / `envDir` decides which env values a Vite build inlines, so the
 * publish scan reads them from the app's own resolved config. The real-build case runs the app's Vite (a minimal
 * app under examples/.e2e-*, so it resolves the workspace's vite) and never pushes: the scan blocks first.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { builtEnvOptions, readViteEnvConfig } from "./build.js";
import { readBuiltEnv } from "./scan.js";
import { publishSnapshot } from "./snapshot.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
/** A value that identifies nothing but itself, made at run time. */
const token = (label: string) => `${label}-${randomBytes(6).toString("hex")}`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("readBuiltEnv with the app's env config", () => {
  it("searches a custom prefix's values in the config's envDir as well as the root", () => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-viteenv-"));
    dirs.push(root);
    mkdirSync(path.join(root, "env"));
    const inDir = token("envdir-value");
    const inRoot = token("root-value");
    const server = token("server-only");
    writeFileSync(
      path.join(root, "env", ".env.production"),
      `APP_TOKEN=${inDir}\nSERVER_SECRET=${server}\nAPP_REF=$SERVER_SECRET\nOTHER=${token("o")}\n`,
    );
    writeFileSync(
      path.join(root, ".env"),
      `APP_OLD=${inRoot}\nVITE_STILL=${token("vite-default")}\n`,
    );

    const before = readBuiltEnv(root, {});
    expect(before.has("APP_TOKEN")).toBe(false);

    const env = readBuiltEnv(
      root,
      { APP_FROM_SHELL: token("shell-value") },
      { prefixes: ["APP_"], envDirs: ["env"] },
    );
    expect(env.get("APP_TOKEN")).toEqual([inDir]);
    expect(env.get("APP_OLD")).toEqual([inRoot]);
    expect(env.get("APP_REF")).toContain(server);
    expect(env.has("APP_FROM_SHELL")).toBe(true);
    // VITE_ and NEXT_PUBLIC_ are always searched for, a custom prefix only adds to them.
    expect(env.has("VITE_STILL")).toBe(true);
    expect(env.has("SERVER_SECRET")).toBe(false);
    expect(env.has("OTHER")).toBe(false);
  });
});

describe("a Vite app with a custom envPrefix and envDir", () => {
  let app: string;
  let secret: string;

  beforeAll(() => {
    // Under examples/ (git-ignored `.e2e-*`) so the app resolves vite from the workspace.
    app = mkdtempSync(path.join(repoRoot, "examples", ".e2e-viteenv-"));
    secret = token("app-secret");
    writeFileSync(
      path.join(app, "package.json"),
      JSON.stringify({ name: "viteenv", private: true, type: "module" }),
    );
    writeFileSync(
      path.join(app, "vite.config.mjs"),
      'export default { envPrefix: ["APP_", "VITE_"], envDir: "config/env", logLevel: "silent" };\n',
    );
    writeFileSync(
      path.join(app, "index.html"),
      '<!doctype html>\n<html><head><meta name="k" content="%APP_TOKEN%"></head><body>Hi</body></html>\n',
    );
    mkdirSync(path.join(app, "config", "env"), { recursive: true });
    writeFileSync(
      path.join(app, "config", "env", ".env.production"),
      `APP_TOKEN=${secret}\n`,
    );
  });
  afterAll(() => rmSync(app, { recursive: true, force: true }));

  it("reads the prefixes and env folder from the app's own config", async () => {
    const config = await readViteEnvConfig(app);
    expect(config.prefixes).toEqual(["APP_", "VITE_"]);
    expect(config.envDir).toBe(path.join(app, "config", "env"));
    expect(await builtEnvOptions(app)).toEqual({
      prefixes: ["APP_", "VITE_"],
      envDirs: [path.join(app, "config", "env")],
    });
  }, 30_000);

  it("blocks the publish when the build inlined a custom-prefix value, naming the file, line and column", async () => {
    const result = await publishSnapshot({
      root: app,
      remote: path.join(app, "no-remote.git"),
      title: "Env check",
      frames: [{ name: "Home", route: "/" }],
      publicAcknowledged: true,
    });
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "scan")
      throw new Error(`expected a scan block, got ${JSON.stringify(result)}`);
    expect(result.findings).toEqual([
      expect.objectContaining({
        file: "app/index.html",
        line: expect.any(Number),
        what: "built env value APP_TOKEN",
        masked: `${secret.slice(0, 4)}…`,
      }),
    ]);
    expect(result.message).toMatch(
      /app\/index\.html:\d+:\d+: built env value APP_TOKEN/,
    );
    expect(result.message).not.toContain(secret);
  }, 60_000);

  it("says plainly when the config can't be read", async () => {
    const broken = mkdtempSync(
      path.join(repoRoot, "examples", ".e2e-viteenv-broken-"),
    );
    dirs.push(broken);
    writeFileSync(
      path.join(broken, "package.json"),
      JSON.stringify({ name: "broken", private: true, type: "module" }),
    );
    writeFileSync(
      path.join(broken, "vite.config.mjs"),
      'throw new Error("config exploded");\n',
    );
    await expect(readViteEnvConfig(broken)).rejects.toThrow(
      /Couldn't read the app's vite.config.*\n.*config exploded/s,
    );
  }, 30_000);
});
