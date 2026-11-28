#!/usr/bin/env node
// `npm run theme:shots -- --label before|after [--compare]` (#782): screenshots of the key screens
// (canvas home, editor, Inspector, Tokens, command palette, Hand off sheet, variant board) in light
// and dark, for the before/after pictures on every theme PR (#538).
//
// Runs e2e/theme-shots.shots.ts (fake agent, temp demo copy, e2e/helpers.ts) with its own Playwright
// config and saves the PNGs to test-results/theme-shots/<label>/. `--compare` then writes
// test-results/theme-shots/index.html: each shot of `before` next to the same shot of `after`.
// Needs the packages built first (`npm run pree2e`). Not part of `npm test`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const product = fileURLToPath(new URL("..", import.meta.url));
export const shotsRoot = join(product, "test-results", "theme-shots");

const USAGE = "Usage: npm run theme:shots -- [--label before|after] [--compare]";

/** `--label <name>` (default "after"; letters, digits, - and _) and `--compare`. Throws on anything else. */
export function parseArgs(argv) {
  const opts = { label: "after", compare: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--compare") opts.compare = true;
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--label" || a.startsWith("--label=")) {
      const v = a === "--label" ? argv[++i] : a.slice("--label=".length);
      if (!v || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(v)) throw new Error(`--label needs a name like before or after, got ${JSON.stringify(v ?? "")}`);
      opts.label = v;
    } else throw new Error(`Unknown argument ${JSON.stringify(a)}`);
  }
  return opts;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * The side-by-side page: one row per shot name (e.g. "03-inspector-dark.png") found under either
 * label, `left` on the left and `right` on the right, a placeholder where one side has no such shot.
 * `shots` maps each label to the file names it has.
 */
export function buildIndex(shots, left = "before", right = "after") {
  const names = [...new Set([...(shots[left] ?? []), ...(shots[right] ?? [])])].sort();
  const cell = (label, name) =>
    (shots[label] ?? []).includes(name)
      ? `<a href="${esc(label)}/${esc(name)}"><img src="${esc(label)}/${esc(name)}" alt="${esc(name)}, ${esc(label)}" loading="lazy"></a>`
      : `<p class="missing">No ${esc(label)} shot</p>`;
  const rows = names
    .map((name) => {
      const title = name.replace(/\.png$/, "").replace(/^\d+-/, "");
      return `<section><h2>${esc(title)}</h2><div class="pair"><figure><figcaption>${esc(left)}</figcaption>${cell(left, name)}</figure><figure><figcaption>${esc(right)}</figcaption>${cell(right, name)}</figure></div></section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Theme shots: ${esc(left)} / ${esc(right)}</title>
<style>
:root { color-scheme: light dark; font: 14px/1.4 system-ui, sans-serif; }
body { margin: 16px; }
section { margin: 0 0 32px; }
h2 { font-size: 16px; margin: 0 0 8px; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
figure { margin: 0; }
figcaption { font-weight: 600; margin-bottom: 4px; }
img { width: 100%; height: auto; border: 1px solid #8884; display: block; }
.missing { padding: 24px; border: 1px dashed #8888; text-align: center; }
</style>
</head>
<body>
<h1>Theme shots: ${esc(left)} / ${esc(right)}</h1>
${names.length ? rows : "<p>No shots yet: run <code>npm run theme:shots -- --label before</code> and <code>-- --label after</code>.</p>"}
</body>
</html>
`;
}

const pngs = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".png")) : []);

/** Write test-results/theme-shots/index.html comparing `before` with `after`; returns its path. */
export function writeIndex(root = shotsRoot, left = "before", right = "after") {
  mkdirSync(root, { recursive: true });
  const file = join(root, "index.html");
  writeFileSync(file, buildIndex({ [left]: pngs(join(root, left)), [right]: pngs(join(root, right)) }, left, right));
  return file;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const out = join(shotsRoot, opts.label);
  rmSync(out, { recursive: true, force: true });
  const pw = spawnSync(
    process.execPath,
    [join(product, "node_modules", "@playwright", "test", "cli.js"), "test", "--config", join(product, "e2e", "theme-shots.config.ts")],
    { cwd: product, stdio: "inherit", env: { ...process.env, INSPA_THEME_SHOTS_DIR: out } },
  );
  const saved = pngs(out);
  console.log(`\n${saved.length} shot(s) in ${out}`);
  if (opts.compare) console.log(`Side by side: ${writeIndex()}`);
  process.exit(pw.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
