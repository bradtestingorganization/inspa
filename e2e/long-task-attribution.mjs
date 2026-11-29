// Which script ran in a long task (#416, follow-up from #743): the long-task rows (`longTask`, `longTaskV2`,
// `longTask40x8`) read only the longest duration, so an over-budget round said nothing about where to look. The perf
// spec's observer keeps the entries over 50 ms as plain records (`long-animation-frame` entries with their `scripts`,
// `longtask` entries with their container); these pure functions pick the one a round's reading came from and write
// the line the perf log and the job summary print. Unit tests: e2e/long-task-attribution.test.mjs.

/** The browser reports long tasks and long animation frames over this, ms. */
export const LONG_MS = 50;

const LOAF = "long-animation-frame";
const r1 = (n) => Math.round(n * 10) / 10;

/**
 * The entry a round's reading `value` (the longest of its measured gestures' longest tasks) came from: the entry whose
 * duration is closest to it, within 0.5 ms (warm-up gestures are observed too, and their entries are not the
 * reading). A `longtask` entry is paired with the long animation frame it ran in (same document, overlapping), which
 * carries the scripts. `undefined` when the value is not a long task or no entry matches it.
 */
export function attributed(entries, value) {
  if (!(value > LONG_MS)) return undefined;
  let best;
  for (const e of entries) {
    const d = Math.abs(e.duration - value);
    if (d <= 0.5 && (!best || d < Math.abs(best.duration - value) || (d === Math.abs(best.duration - value) && e.entryType === LOAF))) best = e;
  }
  if (!best) return undefined;
  if (best.entryType === LOAF) return { entry: best };
  const frame = entries.find(
    (e) => e.entryType === LOAF && e.href === best.href && e.startTime <= best.startTime + 1 && e.startTime + e.duration >= best.startTime + best.duration - 1,
  );
  return frame ? { entry: best, frame } : { entry: best };
}

/** A long animation frame's time split, ms: its scripts, its style and layout, its render (rAF to paint), the rest. */
export function split(frame) {
  const end = frame.startTime + frame.duration;
  const script = (frame.scripts ?? []).reduce((s, x) => s + x.duration, 0);
  const render = frame.renderStart > 0 ? end - frame.renderStart : 0;
  const styleAndLayout = frame.styleAndLayoutStart > 0 ? end - frame.styleAndLayoutStart : 0;
  // What neither its scripts nor its render account for (work outside script, such as a layout or decode in a task
  // the frame attributes to no script, or time in another document).
  const other = Math.max(0, frame.duration - script - render);
  return { script: r1(script), styleAndLayout: r1(styleAndLayout), render: r1(render), other: r1(other) };
}

/** `http://127.0.0.1:5173/src/App.tsx?t=1` → `/src/App.tsx`; empty stays empty. */
const shortUrl = (url) => {
  if (!url) return "";
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/** One script of a long animation frame: duration, what invoked it, and where its code is. */
export function scriptLine(s) {
  const where = [s.sourceFunctionName || "(anonymous)", shortUrl(s.sourceURL) + (s.sourceCharPosition >= 0 ? `:${s.sourceCharPosition}` : "")]
    .filter(Boolean)
    .join(" ");
  const forced = s.forcedStyleAndLayoutDuration > 0 ? `, forced style+layout ${r1(s.forcedStyleAndLayoutDuration)} ms` : "";
  return `${r1(s.duration)} ms ${s.invokerType || "?"} ${s.invoker || "?"} → ${where}${forced}`;
}

/**
 * The line for an attributed long task: its type, duration and document, the frame's script/style+layout/render
 * split, and its longest scripts (up to `top`). A `longtask` with no frame names its container instead.
 */
export function attributionLine(a, top = 3) {
  const { entry, frame } = a;
  const head = `${entry.entryType} ${r1(entry.duration)} ms in ${entry.href || "?"}`;
  const f = entry.entryType === LOAF ? entry : frame;
  if (!f) {
    const c = entry.container ? ` (container ${[entry.container.type, entry.container.src || entry.container.name].filter(Boolean).join(" ")})` : "";
    return `${head}${c}; no long animation frame, so no script attribution`;
  }
  const s = split(f);
  const blocking = f.blockingDuration > 0 ? `, blocking ${r1(f.blockingDuration)} ms` : "";
  const scripts = [...(f.scripts ?? [])].sort((x, y) => y.duration - x.duration).slice(0, top);
  const frameNote = f === entry ? "" : `; in a ${r1(f.duration)} ms long animation frame`;
  return `${head}${frameNote}${blocking}; script ${s.script} ms, style+layout ${s.styleAndLayout} ms, render ${s.render} ms, other ${s.other} ms; scripts: ${scripts.length ? scripts.map(scriptLine).join(" | ") : "none attributed"}`;
}
