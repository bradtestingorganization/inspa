// The render-diff of the compat matrix (#225): how far one screenshot of a screen is from another,
// the same screen in Chromium and in WebKit. Pure: two PNG buffers in, a ratio and a diff image out.
//
// pixelmatch decides per pixel, with its anti-aliasing detection on, so a glyph edge that one engine
// smooths differently is not a difference; what is left is counted against every pixel of the larger
// of the two images. When the sizes differ (WebKit laid a page out taller), the part only one image
// has counts as differing: a page that is a different height renders differently.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

/** The share of pixels that may differ before a screen is a WebKit-only difference (budgets.json `renderDiff`). */
export const DEFAULT_TOLERANCE = 0.005;
/** pixelmatch's per-pixel colour threshold (0 to 1): its own default, which ignores sub-perceptual shifts. */
export const DEFAULT_THRESHOLD = 0.1;

/** The top-left `width` x `height` pixels of a decoded PNG. */
function crop(png, width, height) {
  if (png.width === width && png.height === height) return png.data;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) png.data.copy(data, y * width * 4, y * png.width * 4, y * png.width * 4 + width * 4);
  return data;
}

/**
 * Compare two PNG buffers.
 *   tolerance  the share of differing pixels (0 to 1) above which `over` is true
 *   threshold  pixelmatch's per-pixel colour threshold
 * Returns `{ width, height, sizeMatch, differing, total, ratio, over, diff }`: `diff` is a PNG buffer
 * of the larger size, the differing pixels in red over a faded copy of `a`, and the part only one
 * image has in red too. Throws when a buffer is not a PNG.
 */
export function renderDiff(a, b, { tolerance = DEFAULT_TOLERANCE, threshold = DEFAULT_THRESHOLD } = {}) {
  if (!(tolerance >= 0 && tolerance <= 1)) throw new Error(`tolerance must be a share between 0 and 1, got ${tolerance}`);
  const left = PNG.sync.read(a);
  const right = PNG.sync.read(b);
  const width = Math.max(left.width, right.width);
  const height = Math.max(left.height, right.height);
  const cw = Math.min(left.width, right.width);
  const ch = Math.min(left.height, right.height);
  const common = new PNG({ width: cw, height: ch });
  const inCommon = cw && ch ? pixelmatch(crop(left, cw, ch), crop(right, cw, ch), common.data, cw, ch, { threshold, includeAA: false }) : 0;
  const total = width * height;
  // Everything outside the area both images cover is in one of them only: it differs.
  const differing = inCommon + (total - cw * ch);
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (x < cw && y < ch) common.data.copy(out.data, o, (y * cw + x) * 4, (y * cw + x) * 4 + 4);
      else out.data.set([255, 0, 0, 255], o);
    }
  const ratio = total === 0 ? 0 : differing / total;
  return {
    width,
    height,
    sizeMatch: left.width === right.width && left.height === right.height,
    differing,
    total,
    ratio,
    over: ratio > tolerance,
    diff: PNG.sync.write(out),
  };
}

/** A ratio as people read it in the report: "0.42%". */
export const percent = (ratio) => `${(ratio * 100).toFixed(2)}%`;

/**
 * Every render-diff.json a matrix run's checks wrote (`<dir>/_checks/<id>/render-diff.json`), read
 * without trusting it: a file that is not a render-diff record is named in `unreadable`. Each record
 * gets `dir`, its folder relative to `dir`, for the artifact paths.
 */
export function collectRenderDiffs(dir) {
  const records = [];
  const unreadable = [];
  const root = join(dir, "_checks");
  if (!existsSync(root)) return { records, unreadable };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = join(root, entry.name, "render-diff.json");
    if (!entry.isDirectory() || !existsSync(file)) continue;
    try {
      const r = JSON.parse(readFileSync(file, "utf8"));
      if (typeof r?.fixture !== "string" || !Array.isArray(r.screens)) throw new Error("not a render-diff record");
      records.push({ ...r, dir: join("_checks", entry.name) });
    } catch {
      unreadable.push(join("_checks", entry.name, "render-diff.json"));
    }
  }
  records.sort((a, b) => a.fixture.localeCompare(b.fixture));
  return { records, unreadable };
}

/**
 * The WebKit-only differences of a run: every screen over its tolerance, by fixture. Returns
 * `{ differences, notShot, markdown }`: `differences` is what the WebKit-only bugs count of gate test
 * 10 takes (lib/webkit-only.mjs); `notShot` the screens that could not be shot (`{ fixture, screen }`,
 * `screen: null` when the whole fixture was not), whose age the count keeps.
 */
export function webkitOnlyDifferences({ records, unreadable = [] }) {
  const differences = [];
  for (const r of records)
    for (const s of r.screens)
      if (s.over)
        differences.push({
          fixture: r.fixture,
          screen: s.screen,
          route: s.route,
          ratio: s.ratio,
          tolerance: r.tolerance,
          diff: join(r.dir, s.files?.diff ?? "")
            .split("\\")
            .join("/"),
        });
  const lines = ["### WebKit-only differences", ""];
  if (records.length === 0) lines.push("No render-diff check ran: no Chromium/WebKit screenshots to compare.");
  else {
    // Only a screen that was shot in both engines counts: one with an error compared nothing, so it can be neither "None" nor "within".
    const shot = records.map((r) => r.screens.filter((s) => !s.error).length);
    const shotScreens = shot.reduce((a, b) => a + b, 0);
    const shotFixtures = shot.filter((n) => n > 0).length;
    // Not shot: a fixture that never got to its screens, or one screen that could not be shot (the others still were).
    const failed = records.flatMap((r) => [
      ...(r.error ? [`- ${r.fixture}: not shot (${String(r.error).split("\n")[0]})`] : []),
      ...r.screens.filter((s) => s.error).map((s) => `- ${r.fixture} ${s.screen} (\`${s.route}\`): not shot (${String(s.error).split("\n")[0]})`),
    ]);
    if (shotScreens === 0) lines.push(`No screen was shot in both Chromium and WebKit, so nothing was compared; ${failed.length} not shot:`);
    else {
      lines.push(
        `${shotFixtures} fixture(s), ${shotScreens} screen(s) shot in Chromium and WebKit at 1280x800; a screen whose pixels differ by more than the tolerance is a WebKit-only difference.`,
        "",
      );
      if (differences.length === 0 && failed.length === 0) lines.push("None: every screen is within its tolerance.");
      else if (differences.length === 0) lines.push(`No WebKit-only difference among the ${shotScreens} screen(s) shot; ${failed.length} not shot:`);
      else {
        lines.push("| Fixture | Screen | Differing pixels | Tolerance | Diff |", "| --- | --- | --- | --- | --- |");
        for (const d of differences)
          lines.push(`| ${d.fixture} | ${d.screen} (\`${d.route}\`) | ${percent(d.ratio)} | ${percent(d.tolerance)} | \`${d.diff}\` |`);
      }
    }
    if (failed.length) lines.push("", ...failed);
    const within = records.flatMap((r) => r.screens.filter((s) => !s.over && !s.error).map((s) => `${r.fixture} ${s.screen} ${percent(s.ratio)}`));
    if (within.length) lines.push("", `Within tolerance: ${within.join(", ")}.`);
  }
  if (unreadable.length) lines.push("", `Unreadable and left out: ${unreadable.join(", ")}.`);
  const notShot = records.flatMap((r) => [
    ...(r.error ? [{ fixture: r.fixture, screen: null }] : []),
    ...r.screens.filter((s) => s.error).map((s) => ({ fixture: r.fixture, screen: s.screen })),
  ]);
  return { differences, notShot, markdown: lines.join("\n") };
}
