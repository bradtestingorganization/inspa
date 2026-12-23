// Playwright project `kit-motion` (derived from this file, see e2e/projects.mjs): @inspa/kit's motion assets (#726,
// P2-10) in real Chromium on a kit fixture page with a stand-in animated element: the player bar plays, pauses, scrubs
// and loops it; the Motion section picks each duration and easing token from motionTokens (IN-14) and flags a raw value
// off-token; the curve preview draws each ease and spring with motionCurvePath and its dot runs once on change; under
// reduced motion the element is still, the bar says "Paused · reduced motion" and the dot rests; light and dark shots.
//
// Master doc › PANEL-Actions › P2-10 ("Rive and Lottie files play in frames; motion values in the inspector"), POL-Motion
// › Motion tokens, E09 (IN-13, IN-14). The page is served from packages/kit itself through page.route, so the CSS and
// motion.js run exactly as the package ships them. The Rive and Lottie runtimes are the editor's; the stand-in is a CSS
// animation driven through the Web Animations API the way the editor drives a runtime's playhead.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const kit = join(dirname(dirname(fileURLToPath(import.meta.url))), "packages", "kit");
const ORIGIN = "http://kit.test";
const LENGTH = 2000;

const PAGE = `<!doctype html><meta charset="utf-8"><title>motion assets</title>
<link rel="stylesheet" href="./tokens.css"><link rel="stylesheet" href="./tokens-dark.css">
<link rel="stylesheet" href="./canvas.css"><link rel="stylesheet" href="./rail.css">
<link rel="stylesheet" href="./inspector.css"><link rel="stylesheet" href="./motion-assets.css">
<style>
  body { margin: 0; background: var(--canvas); color: var(--ink); font-family: var(--sans); }
  .stage { position: relative; display: flex; gap: 24px; padding: 24px; }
  .frame { position: relative; width: 600px; height: 320px; background: var(--white); box-shadow: var(--sh-1); }
  #el { position: absolute; left: 60px; top: 60px; width: 300px; height: 160px; background: #f3efe6; overflow: hidden; }
  #el > b { position: absolute; left: 10px; top: 60px; width: 40px; height: 40px; border-radius: 50%; background: #2f5bff;
    animation: slide ${LENGTH}ms linear infinite paused; }
  @keyframes slide { to { transform: translateX(240px); } }
  .side { display: flex; flex-direction: column; gap: 12px; width: 300px; }
  .panel { background: var(--paper); border-radius: var(--r-4); box-shadow: var(--sh-1); }
  .v-tree.panel { padding: 4px 0; }
  .v-li { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 10px; font-size: 12px; }
  .v-tokpick { position: static; }
</style>
<div class="stage">
  <div class="frame">
    <div id="el"><b></b></div>
    <div class="k-sel" style="left:60px;top:60px;width:300px;height:160px"><i></i><i></i><i></i><i></i></div>
    <span class="k-selchip" id="chip" style="left:60px;top:38px"><span class="k-mmark"></span><span class="k-label">hero.riv</span></span>
    <div class="k-motion" id="bar" data-kind="rive" style="left:60px;top:228px">
      <button class="k-mbtn" id="play" aria-label="Play" title="Play (Space)" data-key="Space">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 3.5v9l7-4.5z"/></svg></button>
      <span class="k-mtrack" id="track" role="slider" tabindex="0" aria-label="Playhead" aria-valuemin="0" aria-valuemax="${LENGTH}" aria-valuenow="0">
        <span class="k-mfill"></span><span class="k-mhead"></span></span>
      <span class="k-mtime" id="time">0:00.00 / 0:02.00</span>
      <button class="k-mbtn k-mloop" id="loop" aria-pressed="true" aria-label="Loop" title="Loop (L)">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 7V6a2 2 0 0 1 2-2h7l-2-2M13 9v1a2 2 0 0 1-2 2H4l2 2"/></svg></button>
      <span class="k-minputs"><button class="k-minput" id="hover" aria-pressed="false">hover</button>
        <button class="k-minput">level <span class="v">3</span></button></span>
      <span class="k-mnote">Paused · reduced motion</span>
    </div>
  </div>
  <div class="side">
    <div class="panel v-tree"><div class="v-li" id="row"><span class="v-kind v-kind--motion"></span>hero.riv</div>
      <div class="v-li"><span class="v-kind"></span>Header</div></div>
    <section class="panel v-sec v-sec--motion" id="sec"><div class="v-sh">Motion</div>
      <div class="v-g2">
        <label class="v-f" id="f-dur"><span class="k">Duration</span><span class="tk"></span><span class="u"></span></label>
        <label class="v-f" id="f-delay"><span class="k">Delay</span><span class="tk">dur-instant</span><span class="u">0ms</span></label>
        <label class="v-f" id="f-ease"><span class="k">Easing</span><span class="tk"></span></label>
        <label class="v-f" id="f-loop"><span class="k">Loop</span><span class="tk">on</span></label>
      </div>
      <div class="v-curve" id="curve"><svg viewBox="0 0 120 48"><path class="g" d="M0 48 L120 48 M0 0 L120 0"/><path id="path"/></svg>
        <span class="x"><span class="y"><i></i></span></span></div>
    </section>
    <div class="v-tokpick" id="pick"></div>
  </div>
</div>
<script type="module">
  import { motionTokens, motionCurvePath, motionTiming, prefersReducedMotion } from "./motion.js";
  const $ = (id) => document.getElementById(id);
  const anim = $("el").firstElementChild.getAnimations()[0];
  const bar = $("bar");
  const fmt = (ms) => "0:" + (ms / 1000).toFixed(2).padStart(5, "0");
  const state = { duration: motionTokens.duration[3], easing: motionTokens.easing[0] };
  function paint() {
    const t = (anim.currentTime % ${LENGTH}) / ${LENGTH};
    const done = anim.playState === "finished";
    const k = done ? 1 : t;
    bar.style.setProperty("--k-t", String(k));
    $("track").setAttribute("aria-valuenow", String(Math.round(k * ${LENGTH})));
    $("time").textContent = fmt(k * ${LENGTH}) + " / " + fmt(${LENGTH});
  }
  (function frame() { paint(); requestAnimationFrame(frame); })();
  function setPlaying(on) {
    if (on) { anim.play(); bar.setAttribute("data-playing", ""); } else { anim.pause(); bar.removeAttribute("data-playing"); }
    $("play").setAttribute("aria-label", on ? "Pause" : "Play");
    $("play").title = on ? "Pause (Space)" : "Play (Space)";
  }
  $("play").onclick = () => setPlaying(anim.playState !== "running");
  $("loop").onclick = () => {
    const on = $("loop").getAttribute("aria-pressed") !== "true";
    $("loop").setAttribute("aria-pressed", String(on));
    anim.effect.updateTiming({ iterations: on ? Infinity : 1 });
    $("f-loop").querySelector(".tk").textContent = on ? "on" : "off";
  };
  $("hover").onclick = () => $("hover").setAttribute("aria-pressed", String($("hover").getAttribute("aria-pressed") !== "true"));
  function scrubTo(x) {
    const r = $("track").getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (x - r.left) / r.width));
    anim.currentTime = t * ${LENGTH} * 0.9999;
  }
  $("track").addEventListener("pointerdown", (e) => {
    setPlaying(false); scrubTo(e.clientX);
    const move = (m) => scrubTo(m.clientX);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", () => window.removeEventListener("pointermove", move), { once: true });
  });
  function runCurve() {
    const c = $("curve");
    const curve = state.easing.value ?? state.easing.spring;
    const timing = motionTiming(curve, state.duration.ms || 600);
    $("path").setAttribute("d", motionCurvePath(curve, 120, 48));
    c.style.setProperty("--v-curve-ease", timing.easing);
    c.style.setProperty("--v-curve-dur", timing.ms + "ms");
    c.removeAttribute("data-run"); void c.offsetWidth; c.setAttribute("data-run", "");
  }
  function fields() {
    const d = $("f-dur");
    d.classList.toggle("v-f--warn", !!state.duration.raw);
    d.querySelector(".tk").textContent = state.duration.raw ? "raw" : state.duration.token.slice(2);
    d.querySelector(".u").textContent = state.duration.ms + "ms";
    $("f-ease").querySelector(".tk").textContent = state.easing.token.replace(/^--/, "");
  }
  function picker() {
    const p = $("pick");
    const opt = (o, kind, label, right, swatch) =>
      '<button class="o' + (state[kind] === o ? " on" : "") + '" data-kind="' + kind + '" data-token="' + o.token + '">' +
      (swatch ? '<svg class="v-curve-sw" viewBox="0 0 24 12"><path d="' + motionCurvePath(swatch, 24, 12) + '"/></svg>' : "") +
      '<span class="n">' + label + '</span><span class="r">' + right + "</span></button>";
    p.innerHTML = '<div class="gh">Duration</div>' +
      motionTokens.duration.map((o) => opt(o, "duration", o.token.slice(2), o.ms + "ms")).join("") +
      '<div class="sep"></div><div class="gh">Easing</div>' +
      motionTokens.easing.map((o) => opt(o, "easing", o.token.replace(/^--/, ""), o.spring ? o.spring.stiffness + " / " + o.spring.damping : "", o.value ?? o.spring)).join("");
  }
  $("pick").addEventListener("click", (e) => {
    const b = e.target.closest(".o"); if (!b) return;
    const list = motionTokens[b.dataset.kind];
    state[b.dataset.kind] = list.find((o) => o.token === b.dataset.token);
    fields(); picker(); runCurve();
  });
  window.__motion = {
    raw(ms) { state.duration = { token: "", ms, raw: true }; fields(); },
    anim, setPlaying, curve: () => ({ ...motionTiming(state.easing.value ?? state.easing.spring, state.duration.ms || 600), d: motionCurvePath(state.easing.value ?? state.easing.spring, 120, 48) }),
  };
  if (prefersReducedMotion()) { bar.setAttribute("data-reduced", ""); anim.currentTime = ${LENGTH} * 0.5; }
  fields(); picker(); runCurve();
  window.__ready = true;
</script>`;

async function open(page: Page): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "" || path === "index.html") return route.fulfill({ contentType: "text/html", body: PAGE });
    if (/^[\w-]+\.js$/.test(path)) return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(kit, path), "utf8") });
    if (/^[\w-]+\.css$/.test(path)) return route.fulfill({ contentType: "text/css", body: readFileSync(join(kit, path), "utf8") });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true);
}

type W = { __motion: { anim: Animation; raw(ms: number): void; curve(): { easing: string; ms: number; d: string } } };
const kt = (page: Page) => page.locator("#bar").evaluate((el) => Number(getComputedStyle(el).getPropertyValue("--k-t")));
const playState = (page: Page) => page.evaluate(() => (window as unknown as W).__motion.anim.playState);

test.describe("motion assets (#726)", () => {
  // playwright.config.ts runs every page under reduced motion; these pages ask for motion, except the reduced one.
  test.use({ contextOptions: { reducedMotion: "no-preference" } });
  test("the player bar plays, pauses, scrubs and loops the element", async ({ page }) => {
    await open(page);
    await expect(page.locator("#bar")).toHaveCSS("height", "32px");
    await expect(page.locator("#bar")).not.toHaveAttribute("data-reduced", "");
    await expect(page.locator(".k-mnote")).toBeHidden();
    // Play
    await page.locator("#play").click();
    await expect(page.locator("#bar")).toHaveAttribute("data-playing", "");
    await expect(page.locator("#play")).toHaveAttribute("aria-label", "Pause");
    expect(await playState(page)).toBe("running");
    await expect.poll(() => kt(page)).toBeGreaterThan(0.1);
    // Pause: the playhead stays where it is
    await page.locator("#play").click();
    await expect(page.locator("#bar")).not.toHaveAttribute("data-playing", "");
    expect(await playState(page)).toBe("paused");
    const held = await kt(page);
    await page.waitForTimeout(250);
    expect(await kt(page)).toBeCloseTo(held, 3);
    // Scrub: press at three quarters of the track, then drag back to a quarter
    const box = (await page.locator("#track").boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
    await page.mouse.down();
    await expect.poll(() => kt(page)).toBeCloseTo(0.75, 1);
    await expect(page.locator("#time")).toHaveText(/^0:01\.[45]\d \/ 0:02\.00$/);
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => kt(page)).toBeCloseTo(0.25, 1);
    const current = await page.evaluate(() => Number((window as unknown as W).__motion.anim.currentTime));
    expect(current).toBeGreaterThan(LENGTH * 0.2);
    expect(current).toBeLessThan(LENGTH * 0.3);
    // The playhead sits where --k-t says, on the track
    const head = (await page.locator(".k-mhead").boundingBox())!;
    expect(Math.abs(head.x - (box.x + box.width * 0.25))).toBeLessThan(4);
    // Loop off: one pass ends at the end and stays there
    await expect(page.locator("#loop")).toHaveAttribute("aria-pressed", "true");
    await page.locator("#loop").click();
    await expect(page.locator("#loop")).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#f-loop .tk")).toHaveText("off");
    await page.locator("#play").click();
    await expect.poll(() => playState(page), { timeout: 4000 }).toBe("finished");
    await expect.poll(() => kt(page)).toBe(1);
    // A Rive state-machine input chip toggles
    await page.locator("#hover").click();
    await expect(page.locator("#hover")).toHaveAttribute("aria-pressed", "true");
    // Strokes are one device pixel at any zoom
    await page.locator("#bar").evaluate((el) => el.style.setProperty("--k-zoom", "2"));
    await expect(page.locator(".k-mfill")).toHaveCSS("height", "1px");
    // The time is mono, tabular
    await expect(page.locator("#time")).toHaveCSS("font-variant-numeric", "tabular-nums");
  });

  test("the Motion section picks every duration and easing token, and flags a raw value", async ({ page }) => {
    await open(page);
    const durations = await page.locator('#pick .o[data-kind="duration"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-token")));
    // The steps shortest first, then the V3 springs' settle times and the fade (#1089, V3-01)
    expect(durations).toEqual([
      ...["--dur-instant", "--dur-1", "--dur-2", "--dur-3", "--dur-4", "--dur-settle"],
      ...["--dur-snap", "--dur-glide", "--dur-soft", "--dur-camera", "--dur-fade"],
    ]);
    for (const token of durations) {
      await page.locator(`#pick .o[data-token="${token}"]`).click();
      await expect(page.locator("#f-dur .tk")).toHaveText(token!.slice(2));
      const ms = await page.evaluate((t) => getComputedStyle(document.documentElement).getPropertyValue(t!).trim(), token);
      await expect(page.locator("#f-dur .u")).toHaveText(ms);
      await expect(page.locator(`#pick .o[data-token="${token}"]`)).toHaveClass(/\bon\b/);
      // Two tokens share a value (--dur-3 and --dur-glide are both 220 ms): the pick is the token, so only one is on
      await expect(page.locator('#pick .o[data-kind="duration"].on')).toHaveCount(1);
      await expect(page.locator("#f-dur")).not.toHaveClass(/v-f--warn/);
    }
    await page.locator('#pick .o[data-token="--dur-3"]').click();
    const easings = await page.locator('#pick .o[data-kind="easing"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-token")));
    expect(easings).toEqual(["--ease-out", "--ease-in-out", "--ease-exit", "spring.camera", "spring.cursor", "spring.pick"]);
    for (const token of easings) {
      await page.locator(`#pick .o[data-token="${token}"]`).click();
      await expect(page.locator("#f-ease .tk")).toHaveText(token!.replace(/^--/, ""));
      const want = await page.evaluate(() => (window as unknown as W).__motion.curve());
      await expect(page.locator("#path")).toHaveAttribute("d", want.d);
      // The dot runs once, on the curve's own timing: across in linear time, up on the easing
      const run = await page.locator("#curve .y").evaluate((el) =>
        el.getAnimations().map((a) => ({
          easing: (a.effect as KeyframeEffect).getComputedTiming().easing,
          duration: (a.effect as KeyframeEffect).getComputedTiming().duration,
          iterations: (a.effect as KeyframeEffect).getComputedTiming().iterations,
        })),
      );
      expect(run).toHaveLength(1);
      expect(run[0]!.iterations).toBe(1);
      expect(run[0]!.duration).toBe(want.ms);
      const fn = await page.locator("#curve .y").evaluate((el) => getComputedStyle(el).animationTimingFunction);
      const nums = (v: string) => (v.match(/-?[\d.]+/g) ?? []).map(Number);
      if (token!.startsWith("spring")) {
        // Chromium spells each stop with its place: "linear(0 0%, 0.03 2.94%, ... 1 100%)"; the values are the samples
        const values = fn
          .slice(7, -1)
          .split(",")
          .map((stop) => Number(stop.trim().split(" ")[0]));
        expect(values).toEqual(nums(want.easing));
      } else expect(nums(fn)).toEqual(nums(want.easing));
      await page.locator("#curve").screenshot({ path: test.info().outputPath(`curve-${token!.replace(/[^\w]+/g, "-")}.png`) });
    }
    // A raw value is allowed, flagged off-token
    await page.evaluate(() => (window as unknown as W).__motion.raw(250));
    await expect(page.locator("#f-dur")).toHaveClass(/v-f--warn/);
    await expect(page.locator("#f-dur .u")).toHaveText("250ms");
  });

  test("under reduced motion the element is still, the bar says so, play stays, the dot rests", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page);
    await expect(page.locator("#bar")).toHaveAttribute("data-reduced", "");
    await expect(page.locator(".k-mnote")).toBeVisible();
    await expect(page.locator(".k-mnote")).toHaveText("Paused · reduced motion");
    expect(await playState(page)).toBe("paused");
    await expect(page.locator("#play")).toBeEnabled();
    expect(await page.locator("#curve .x, #curve .y").evaluateAll((els) => els.flatMap((e) => e.getAnimations()).length)).toBe(0);
    const dot = (await page.locator("#curve i").boundingBox())!;
    const box = (await page.locator("#curve").boundingBox())!;
    expect(Math.round(dot.x + dot.width / 2 - box.x)).toBe(128);
    expect(Math.round(dot.y + dot.height / 2 - box.y)).toBe(8);
    await page.screenshot({ path: test.info().outputPath("reduced-motion.png") });
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`reads in ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      if (scheme === "dark") await page.evaluate(() => document.body.classList.add("e-dark"));
      await page.locator('#pick .o[data-token="spring.pick"]').click();
      const time = await page.locator("#time").evaluate((el) => getComputedStyle(el).color);
      const ground = await page.locator("#bar").evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(time).not.toBe(ground);
      await page.waitForTimeout(700);
      await page.screenshot({ path: test.info().outputPath(`motion-${scheme}.png`) });
    });
  }

  test("a video of scrubbing", async ({ browser }) => {
    const context = await browser.newContext({
      reducedMotion: "no-preference",
      recordVideo: { dir: test.info().outputPath("video"), size: { width: 1000, height: 760 } },
    });
    const page = await context.newPage();
    await open(page);
    const box = (await page.locator("#track").boundingBox())!;
    await page.locator("#play").click();
    await page.waitForTimeout(800);
    await page.mouse.move(box.x + 4, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 40 });
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2, { steps: 30 });
    await page.mouse.up();
    await expect.poll(() => kt(page)).toBeCloseTo(0.4, 1);
    for (const t of ["--ease-out", "--ease-in-out", "spring.camera"]) {
      await page.locator(`#pick .o[data-token="${t}"]`).click();
      await page.waitForTimeout(700);
    }
    await context.close();
  });
});
