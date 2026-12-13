#!/usr/bin/env node
// Preview builds: a real production build of a compat fixture under each environment below, checking that
// preview mode is on only when asked for (INSPA_PREVIEW=1) and never by a host's preview deployment.
//
//   node scripts/compat/preview-builds.mjs [vite-react19] [next-app-client] [--only <scenario,...>]
//
// Run `npm run build` in product/ first (the fixtures load the built @inspa/vite-plugin and @inspa/next).
// Each fixture is installed from its own lockfile into the compat cache (scripts/compat/lib/prepare.mjs),
// under the machine-wide compat lock. For every scenario below the fixture is built with exactly that
// environment (all host and Inspa variables of this shell removed first), then the output is read:
//   - preview: the client JavaScript has the overlay (`inspa:select`) and the page has `data-inspa-src`
//   - not preview: neither is anywhere in the output
//   - the build log has the "[inspa] Preview mode on" line exactly when preview mode is expected
//   - the client output never has the absolute path of the project
// It prints a table and the client JavaScript size of a preview build against a plain one, and exits 1
// when any scenario is not what it expects.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { validateManifest, resolveMode } from "./lib/manifest.mjs";
import { acquireLock, applyMode, cleanEnv, prepareLockfileFixture, resolveFixture, unlinkMode } from "./lib/prepare.mjs";

/**
 * Build environments. Preview mode is opt-in only (`INSPA_PREVIEW=1`): Inspa does not host whole apps (https://inspa.app/docs/no-project-hosting.html),
 * so a host's preview build must be a plain production build (packages/vite-plugin/src/preview-env.ts).
 */
export const SCENARIOS = [
  { name: "no host", env: {}, preview: false },
  { name: "Vercel preview", env: { VERCEL: "1", VERCEL_ENV: "preview" }, preview: false },
  { name: "Netlify deploy-preview", env: { NETLIFY: "true", CONTEXT: "deploy-preview" }, preview: false },
  { name: "Render pull request", env: { RENDER: "true", IS_PULL_REQUEST: "true" }, preview: false },
  { name: "INSPA_PREVIEW=1", env: { INSPA_PREVIEW: "1" }, preview: true },
  { name: "Vercel production, INSPA_PREVIEW=1", env: { VERCEL: "1", VERCEL_ENV: "production", INSPA_PREVIEW: "1" }, preview: true },
];

const HOST_VARS = /^(VERCEL|NETLIFY|CONTEXT|RENDER|IS_PULL_REQUEST|CF_PAGES|INSPA_|INPLACE_|NEXT_PHASE|NODE_ENV$)/; // respa-rename: keep

/** This shell's environment without any host or Inspa variable, plus `extra`. */
export function buildEnv(extra, base = process.env) {
  const env = cleanEnv({}, base);
  for (const k of Object.keys(env)) if (HOST_VARS.test(k)) delete env[k];
  return { ...env, NEXT_TELEMETRY_DISABLED: "1", ...extra };
}

function files(dir, keep = () => true, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) files(p, keep, out);
    else if (keep(p)) out.push(p);
  }
  return out;
}

const text = (list) => list.map((f) => readFileSync(f, "utf8")).join("\n");
const isText = (f) => /\.(js|mjs|cjs|html|rsc|json|css)$/.test(f);

const KINDS = {
  vite: {
    build: (workDir, env) =>
      spawnSync(process.execPath, [join(workDir, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", "dist-preview", "--emptyOutDir"], {
        cwd: workDir,
        env,
        encoding: "utf8",
      }),
    output: (workDir) => {
      const all = files(join(workDir, "dist-preview"), isText);
      return { all, client: all.filter((f) => f.endsWith(".js")) };
    },
    clean: (workDir) => rmSync(join(workDir, "dist-preview"), { recursive: true, force: true }),
  },
  next: {
    build: (workDir, env) =>
      spawnSync(process.execPath, [join(workDir, "node_modules", "next", "dist", "bin", "next"), "build"], { cwd: workDir, env, encoding: "utf8" }),
    output: (workDir) => {
      const next = join(workDir, ".next");
      const client = files(join(next, "static"), (f) => f.endsWith(".js"));
      // Server output (prerendered HTML and the server bundles) carries the stamped markup.
      const all = [...client, ...files(join(next, "server"), isText)];
      return { all, client };
    },
    clean: (workDir) => rmSync(join(workDir, ".next"), { recursive: true, force: true }),
  },
};

export function inspect({ all, client }, workDir) {
  const allText = text(all);
  const clientText = text(client);
  return {
    stamped: allText.includes("data-inspa-src"),
    overlay: clientText.includes("inspa:select"),
    leaksRoot: clientText.includes(workDir),
    clientBytes: client.reduce((n, f) => n + statSync(f).size, 0),
    clientGzip: client.reduce((n, f) => n + gzipSync(readFileSync(f)).length, 0),
  };
}

async function runFixture(name, only) {
  const fixtureDir = resolveFixture(name);
  const manifest = JSON.parse(readFileSync(join(fixtureDir, "compat.json"), "utf8"));
  validateManifest(manifest);
  const kind = manifest.labels?.framework === "next" ? KINDS.next : KINDS.vite;
  const mode = resolveMode(manifest, "plugin");
  const { workDir } = prepareLockfileFixture(fixtureDir, manifest.name, { log: (m) => console.log(m) });
  applyMode(workDir, mode);
  const rows = [];
  try {
    for (const s of SCENARIOS) {
      if (only && !only.includes(s.name)) continue;
      kind.clean(workDir);
      const t0 = Date.now();
      const r = kind.build(workDir, buildEnv(s.env));
      const log = `${r.stdout ?? ""}${r.stderr ?? ""}`;
      if (r.status !== 0) {
        rows.push({ fixture: name, scenario: s.name, expect: s.preview, ok: false, why: `build failed (exit ${r.status}): ${log.slice(-1500)}` });
        continue;
      }
      const seen = inspect(kind.output(workDir), workDir);
      const logLines = log.split("\n").filter((l) => l.includes("[inspa] Preview mode on")).length;
      const problems = [];
      if (seen.stamped !== s.preview) problems.push(`data-inspa-src ${seen.stamped ? "present" : "absent"}`);
      if (seen.overlay !== s.preview) problems.push(`overlay ${seen.overlay ? "present" : "absent"}`);
      if (logLines > 0 !== s.preview) problems.push(`build-log line ${logLines ? "printed" : "missing"}`);
      if (logLines > 1) problems.push(`build-log line printed ${logLines} times`);
      if (seen.leaksRoot) problems.push("client output contains the project's absolute path");
      rows.push({
        fixture: name,
        scenario: s.name,
        expect: s.preview,
        ok: problems.length === 0,
        why: problems.join("; "),
        ...seen,
        logLines,
        ms: Date.now() - t0,
      });
    }
  } finally {
    kind.clean(workDir);
    unlinkMode(workDir, mode);
  }
  return rows;
}

async function main(argv) {
  const onlyAt = argv.indexOf("--only");
  const only = onlyAt >= 0 ? argv[onlyAt + 1].split(",") : null;
  const fixtures = argv.filter((a, i) => !a.startsWith("--") && (onlyAt < 0 || i !== onlyAt + 1));
  const release = await acquireLock({ log: (m) => console.log(m) });
  const rows = [];
  try {
    for (const f of fixtures.length ? fixtures : ["vite-react19", "next-app-client"]) rows.push(...(await runFixture(f, only)));
  } finally {
    release();
  }
  console.log("\n| fixture | host environment | expected | stamped | overlay | log line | client JS (gzip) | result |");
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    const size = r.clientBytes === undefined ? "" : `${(r.clientBytes / 1024).toFixed(1)} KB (${(r.clientGzip / 1024).toFixed(1)} KB)`;
    console.log(
      `| ${r.fixture} | ${r.scenario} | ${r.expect ? "preview" : "off"} | ${r.stamped ?? ""} | ${r.overlay ?? ""} | ${r.logLines ?? ""} | ${size} | ${r.ok ? "ok" : `FAIL: ${r.why}`} |`,
    );
  }
  for (const fixture of new Set(rows.map((r) => r.fixture))) {
    const off = rows.find((r) => r.fixture === fixture && r.scenario === "no host" && r.ok);
    const on = rows.find((r) => r.fixture === fixture && r.expect && r.ok);
    if (off && on)
      console.log(
        `${fixture}: preview mode adds ${((on.clientBytes - off.clientBytes) / 1024).toFixed(1)} KB of client JavaScript (${((on.clientGzip - off.clientGzip) / 1024).toFixed(1)} KB gzipped)`,
      );
  }
  return rows.every((r) => r.ok) ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(2);
    },
  );
}
