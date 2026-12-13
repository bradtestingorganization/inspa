// The sample app in the desktop bundle (#1396, ON-5): examples/ledgerly's source and nothing it only needs for tests.
//
// The founder's call on #1396 (11 Dec, option b): the bundle ships the sample's SOURCE only, and its run dependencies
// (react, react-dom, vite, @vitejs/plugin-react: 40-45 MiB with Vite's native bundler) are installed on first use,
// with progress, into a folder the user can write to. The 280 MiB budget and the signed bundle stay as they are:
// no .node file ships under sample/, so nothing new needs signing.
//
// resources/sample/ holds:
//   ledgerly/      the template: index.html, vite.config.ts, tsconfig.json, src/ (no tests), a package.json whose
//                  dependencies are pinned to the exact versions in the repo's lockfile (the ones CI tests)
//   setup.mjs      copies the template out and installs it (scripts/sample-setup.mjs; its header has the contract)
//   sample.json    { name, template, setup, dependencies }: what the launcher reads
import { spawn, spawnSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCT = join(DESKTOP, "..", "..");

export const SAMPLE_NAME = "Ledgerly";
export const SAMPLE_SOURCE = join(PRODUCT, "examples", "ledgerly");
export const SAMPLE_LOCK = join(PRODUCT, "package-lock.json");
export const SAMPLE_SETUP = join(DESKTOP, "scripts", "sample-setup.mjs");

/** What the sample needs to run (its imports and vite.config.ts), installed on first use. */
export const RUN_DEPENDENCIES = ["react", "react-dom", "vite", "@vitejs/plugin-react"];

/** The plugin the sample's vite.config.ts imports: copied from the bundle's own app/, never fetched. */
export const BUNDLED_DEPENDENCIES = ["@inspa/vite-plugin"];

/** Files of the template, relative to examples/ledgerly: what runs, not its tests or build helpers. */
export function isTemplateFile(rel) {
  const p = rel.split(sep).join("/");
  if (["index.html", "vite.config.ts", "tsconfig.json"].includes(p)) return true;
  if (!p.startsWith("src/")) return false;
  return !/\.test\.[cm]?[jt]sx?$/.test(p) && !/(^|\/)__snapshots__\//.test(p);
}

/** The exact version the repo's lockfile installs for `name` at the top level. */
export function lockedVersion(lock, name) {
  const v = lock.packages?.[`node_modules/${name}`]?.version;
  if (typeof v !== "string" || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(v)) throw new Error(`package-lock.json has no version for ${name}`);
  return v;
}

/**
 * The template's package.json: the run dependencies at the lockfile's exact versions (what CI tests), a `dev`
 * script that the launcher runs like any project's, and none of the repo-only hooks (predev builds the plugin
 * from the repo's source, which is not there).
 */
export function samplePackageJson(lock) {
  return {
    name: "ledgerly",
    version: "0.0.0",
    description: "The inspa sample app: a small React + Vite invoices app.",
    private: true,
    type: "module",
    scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
    dependencies: Object.fromEntries(RUN_DEPENDENCIES.map((n) => [n, lockedVersion(lock, n)])),
  };
}

/** Writes resources/sample (into `out`): the template, setup.mjs and sample.json. Returns `out`. */
export function stageSample(out, { source = SAMPLE_SOURCE, lockFile = SAMPLE_LOCK, setup = SAMPLE_SETUP } = {}) {
  const lock = JSON.parse(readFileSync(lockFile, "utf8"));
  const pkg = samplePackageJson(lock);
  const template = join(out, "ledgerly");
  mkdirSync(template, { recursive: true });
  cpSync(source, template, {
    recursive: true,
    filter: (src) => {
      const rel = relative(source, src);
      if (rel === "") return true;
      // Folders: src/ and what is under it. Files: isTemplateFile. Symlinks: none.
      const st = lstatSync(src);
      if (st.isDirectory()) return rel === "src" || rel.startsWith(`src${sep}`);
      return st.isFile() && isTemplateFile(rel);
    },
  });
  writeFileSync(join(template, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  cpSync(setup, join(out, "setup.mjs"));
  const manifest = { name: SAMPLE_NAME, template: "ledgerly", setup: "setup.mjs", dependencies: pkg.dependencies, linked: BUNDLED_DEPENDENCIES };
  writeFileSync(join(out, "sample.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return out;
}

/** A free TCP port on 127.0.0.1. */
export function freePort() {
  return new Promise((done, fail) => {
    const s = createServer();
    s.on("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

/**
 * Why a setup run failed, never empty: its own error line, else how it ended (exit status, signal, spawn error) and
 * the tail of whatever it printed. A run that printed nothing says so (#1812: macOS gave an empty reason).
 */
export function setupFailure(r, last) {
  if (last?.error) return last.error;
  const how = [
    r.error ? r.error.message : null,
    `exit status ${r.status ?? "none"}`,
    r.signal ? `signal ${r.signal}` : null,
    last ? `last step ${JSON.stringify(last.step)}, no "done"` : `no "done" step`,
  ].filter(Boolean);
  const tail = (s) => (s ?? "").trim().split("\n").slice(-5).join(" | ");
  const out = [r.stderr && `stderr: ${tail(r.stderr)}`, r.stdout && `stdout: ${tail(r.stdout)}`].filter(Boolean);
  return `${how.join(", ")}; ${out.length ? out.join("; ") : "it printed nothing"}`;
}

/**
 * Sets the sample up from `sampleDir` (a resources/sample) into `to` with `node`, then starts it as the launcher
 * would, with only `env` (no Node on PATH but the given one), and fetches its page and its /api/invoices. The
 * check of AC2 (#1396): bundle-runtime runs it on the runtime layout outside the repo, the unit test on this repo's.
 * Returns { setup, html, invoices, startMs }; throws with the setup's or the dev server's output on failure.
 */
export async function setUpAndFetch({ node, sampleDir, to, env, modules, preferOffline = false, timeoutMs = 60_000 }) {
  const args = [join(sampleDir, "setup.mjs"), "--to", to, ...(modules ? ["--modules", modules] : []), ...(preferOffline ? ["--prefer-offline"] : [])];
  const r = spawnSync(node, args, { encoding: "utf8", env, timeout: 10 * 60_000 });
  const lines = (r.stdout ?? "")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const last = lines.at(-1);
  if (r.status !== 0 || last?.step !== "done") throw new Error(`sample setup failed: ${setupFailure(r, last)}`);
  const port = await freePort();
  const started = Date.now();
  const child = spawn(node, [join(to, "node_modules", "vite", "bin", "vite.js"), "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
    cwd: to,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  try {
    const base = `http://127.0.0.1:${port}`;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`the sample's dev server exited (${child.exitCode}): ${out}`);
      if (Date.now() - started > timeoutMs) throw new Error(`the sample's dev server did not answer in ${timeoutMs} ms: ${out}`);
      const res = await fetch(base, { signal: AbortSignal.timeout(2000) }).catch(() => null);
      if (res?.ok) {
        const html = await res.text();
        const invoices = await (await fetch(`${base}/api/invoices`)).json();
        const main = await (await fetch(`${base}/src/main.tsx`)).text();
        return { setup: lines, html, invoices, main, startMs: Date.now() - started };
      }
      await new Promise((d) => setTimeout(d, 200));
    }
  } finally {
    try {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
      else process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill();
    }
  }
}
