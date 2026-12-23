#!/usr/bin/env node
// `npm run e2e:record`: run the full-loop E2E (#11) with video on, then turn the video into
// test-results/media/full-loop.gif (INSPA_RECORD_DIR=<dir> to write it elsewhere, e.g. the docs' media folder).
// Needs `ffmpeg` on PATH for the GIF; without it the .webm is kept and its path printed.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const product = fileURLToPath(new URL("..", import.meta.url));
const out = join(product, "test-results", "record");
const media = process.env.INSPA_RECORD_DIR || join(product, "test-results", "media");
const gif = join(media, "full-loop.gif");

rmSync(out, { recursive: true, force: true });
const pw = spawnSync(process.execPath, [join(product, "node_modules", "@playwright", "test", "cli.js"), "test", "--project", "full-loop", "--output", out], {
  cwd: product,
  stdio: "inherit",
  env: { ...process.env, INSPA_E2E_VIDEO: "1" },
});
if (pw.status !== 0) process.exit(pw.status ?? 1);

const find = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? find(p) : n.endsWith(".webm") ? [p] : [];
  });
const videos = find(out);
if (videos.length === 0) {
  console.error(`No video found under ${out}`);
  process.exit(1);
}
const webm = videos.sort((a, b) => statSync(b).size - statSync(a).size)[0];
mkdirSync(media, { recursive: true });

// Two-pass palette GIF: 8 fps, 800px wide keeps it a few MB.
const filters = "fps=8,scale=800:-1:flags=lanczos";
const ff = spawnSync(
  "ffmpeg",
  [
    "-y",
    "-loglevel",
    "error",
    "-i",
    webm,
    "-vf",
    `${filters},split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4`,
    gif,
  ],
  { stdio: "inherit" },
);
if (ff.error || ff.status !== 0) {
  const kept = join(media, "full-loop.webm");
  copyFileSync(webm, kept);
  console.error(`ffmpeg not available or failed; kept the video at ${kept}`);
  process.exit(ff.error ? 0 : 1);
}
console.log(`Wrote ${gif} (${Math.round(statSync(gif).size / 1024)} KB)`);
