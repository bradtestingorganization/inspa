// V3-01 Motion (master doc › Canvas screens › V3-01 Motion), the e2e half of the motion law: T-MO-05 to T-MO-07.
// Every surface that enters or exits runs on the kit's `liquid` recipes, which own the DOM contract: data-state
// (opening | open | closing | closed) and data-motion (snap | glide | soft | camera | fade).
//
// liquid drives its springs on requestAnimationFrame with inline transform and opacity, not the Web Animations API, so
// while a surface opens `el.getAnimations()` holds only what CSS still runs on it. T-MO-05 asserts that whatever runs
// there touches only transform, opacity and clip-path and is timed on the element's data-motion token (a stray
// one-off keyframe or an ease-out transition fails it). The surfaces covered so far: the rail panel, the inspector, the
// run stack and the composer card (liquid.morph: the capsule's field rising into the card). A menu and History follow
// in a later part of #1089.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/dashboard",
      label: "Dashboard",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
// T-MO-07's aura check holds a fake run (editor-runs RN-4's way): every other test runs no agent, so it starts released.
let hold: FakeHold | undefined;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-motion-");
  seedWorkspace(app, WORKSPACE);
  hold = fakeHold(app);
  hold.release();
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ repoLinked: true }),
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
}

/** Selects frame s1 from its header, which opens the inspector on it. */
async function selectFrame(page: Page) {
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
}

type Sample = {
  state: string | null;
  motion: string | null;
  props: string[];
  easings: string[];
  /** Which animation each easing belongs to (easings[i] ↔ names[i]): kind, name or property, and target. */
  names: string[];
  /**
   * V3-01's loop recipe (the aura, the skeleton shimmer, the logo spiral): infinite CSS animations, linear by design,
   * that run beside a surface's open (a panel opening on a loading list shows its skeleton band). They are not the
   * surface's motion, so they are kept apart from easings and checked as loops: compositor-only (#1246).
   */
  loops: { name: string; props: string[] }[];
  /**
   * A count that rolls in place (MO-ISL-6, `.ed-roll`): the rail's Checks count rolls when a frame's checks arrive
   * mid-open. V3-01 puts it on its own tokens, the new number in on snap and the old one out on the fade (120 ms
   * --ease-exit), so it is kept apart from the surface's easings and checked against those tokens (#1147, #1246).
   */
  rolls: { name: string; easing: string; duration: number; props: string[]; onExit: boolean }[];
  durations: number[];
  transformKeyframe: boolean;
};

/**
 * Samples `selector` on every animation frame from now until it reaches data-state=open (or 3 s): its data-state and
 * data-motion, and every animation running on it or inside it (properties, easing, duration).
 */
function sampleOpening(page: Page, selector: string, opts: { timeout?: number; text?: string } = {}): Promise<Sample[]> {
  return page.evaluate(
    ([sel, limit, text]) =>
      new Promise<Sample[]>((resolve) => {
        const out: Sample[] = [];
        // --ease-exit as computed style serializes it, to compare a rolling count's exit with (#1246).
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.animationTimingFunction = "var(--ease-exit)";
        const exitCurve = getComputedStyle(probe).animationTimingFunction;
        probe.remove();
        const t0 = performance.now();
        const tick = () => {
          // With `text`, the first match that holds it, in any case (one toast among several).
          const el = text
            ? Array.from(document.querySelectorAll<HTMLElement>(sel)).find((e) => e.textContent?.toLowerCase().includes(text.toLowerCase()))
            : document.querySelector<HTMLElement>(sel);
          if (el) {
            // A count that rolls (MO-ISL-6: the rail's Checks count, the History count) is text changing in place, which
            // V3-01 puts on the fade token ("crossfades of text that changes in place (counts, labels)"). It is its own
            // element on its own token, not part of the surface that opens, and it rolls whenever the number changes,
            // so a frame's checks arriving mid-open must not count as the surface's motion (#1147).
            const inRoll = (a: Animation) => {
              const target = (a.effect as KeyframeEffect | null)?.target;
              return target instanceof Element && !!target.closest(".ed-roll");
            };
            const every = el.getAnimations({ subtree: true });
            const all = every.filter((a) => !inRoll(a));
            // Only with motion on: V3-01 M8 stops every loop under reduced motion, so there a running loop stays in the
            // sample and fails T-MO-07's checks as before.
            const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
            const isLoop = (a: Animation) => !reduced && a instanceof CSSAnimation && (a.effect as KeyframeEffect | null)?.getTiming().iterations === Infinity;
            const anims = all.filter((a) => !isLoop(a));
            const props = new Set<string>();
            let transformKeyframe = false;
            for (const a of anims) {
              const eff = a.effect as KeyframeEffect | null;
              if (!eff) continue;
              if (a instanceof CSSTransition) props.add(a.transitionProperty);
              for (const k of eff.getKeyframes()) {
                for (const p of Object.keys(k)) {
                  if (["offset", "easing", "composite", "computedOffset"].includes(p)) continue;
                  props.add(p);
                  if (p === "transform" || p === "translate" || p === "scale") transformKeyframe = true;
                }
              }
            }
            // Chromium reports a CSS `linear()` timing function (the --spring-* tokens) as plain `linear`; read the
            // element's computed timing function so a spring is still visible, while a genuinely linear one-off stays
            // `linear` and fails the spring check below.
            // The timing function CSS gives this animation or transition, as the element computes it ("" for a script's).
            const cssTiming = (a: Animation) => {
              const eff = a.effect as KeyframeEffect | null;
              if (!eff || !(a instanceof CSSAnimation || a instanceof CSSTransition)) return "";
              // On the element that runs it: an ::after's animation is the pseudo-element's style, not its host's.
              const target = eff.target as Element | null;
              const cs = target ? getComputedStyle(target, eff.pseudoElement ?? undefined) : null;
              const list = (a instanceof CSSTransition ? cs?.transitionTimingFunction : cs?.animationTimingFunction) ?? "";
              // A comma list (several transitions or animations on one element): the entry at this one's index.
              const names = (a instanceof CSSTransition ? cs?.transitionProperty : cs?.animationName)?.split(/,\s*/) ?? [];
              const at = Math.max(0, names.indexOf(a instanceof CSSTransition ? a.transitionProperty : a instanceof CSSAnimation ? a.animationName : ""));
              const parts = list.split(/,\s*(?![^()]*\))/);
              return parts[Math.min(at, parts.length - 1)] ?? "";
            };
            const easingOf = (a: Animation) => {
              const reported = String((a.effect as KeyframeEffect | null)?.getTiming().easing ?? "");
              if (reported !== "linear") return reported;
              const css = cssTiming(a);
              return css.startsWith("linear(") ? css : reported;
            };
            // Names an animation for the assertion message: what runs (a CSS animation's name, a transition's
            // property, or a script's Web Animation), on which element, and its pseudo-element if any (#1246).
            const nameOf = (a: Animation) => {
              const eff = a.effect as KeyframeEffect | null;
              const t = eff?.target as HTMLElement | null | undefined;
              const where = t
                ? `${t.tagName.toLowerCase()}${t.dataset?.testid ? `[data-testid=${t.dataset.testid}]` : ""}${
                    typeof t.className === "string" && t.className ? `.${t.className.trim().split(/\s+/).join(".")}` : ""
                  }${eff?.pseudoElement ?? ""}`
                : "(no target)";
              const what =
                a instanceof CSSAnimation
                  ? `css animation ${a.animationName}`
                  : a instanceof CSSTransition
                    ? `css transition ${a.transitionProperty}`
                    : `web animation ${
                        eff
                          ? Object.keys(eff.getKeyframes()[0] ?? {})
                              .filter((k) => !["offset", "easing", "composite", "computedOffset"].includes(k))
                              .join("+")
                          : ""
                      }`;
              // The curve CSS runs it on (Chromium's effect timing reads `linear` for any CSS animation): an `--ease-exit`
              // cubic-bezier or a stray `ease` shows here by value.
              const curve = cssTiming(a);
              return `${what} on ${where}${curve && !curve.startsWith("linear(") ? `, timing ${curve}` : ""}`;
            };
            out.push({
              state: el.dataset.state ?? null,
              motion: el.dataset.motion ?? null,
              props: [...props],
              easings: anims.map(easingOf),
              names: anims.map(nameOf),
              loops: all.filter(isLoop).map((a) => ({
                name: nameOf(a),
                props: [
                  ...new Set(
                    ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((k) =>
                      Object.keys(k).filter((p) => !["offset", "easing", "composite", "computedOffset"].includes(p)),
                    ),
                  ),
                ],
              })),
              durations: anims.map((a) => Number((a.effect as KeyframeEffect | null)?.getTiming().duration ?? 0)),
              transformKeyframe,
              rolls: every.filter(inRoll).map((a) => ({
                name: nameOf(a),
                easing: easingOf(a) === "linear" ? cssTiming(a) || "linear" : easingOf(a),
                duration: Number((a.effect as KeyframeEffect | null)?.getTiming().duration ?? 0),
                props: [
                  ...new Set(
                    ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((k) =>
                      Object.keys(k).filter((p) => !["offset", "easing", "composite", "computedOffset"].includes(p)),
                    ),
                  ),
                ],
                // On the fade's curve: the --ease-exit token, as an element computes it.
                onExit: cssTiming(a) === exitCurve,
              })),
            });
            if (el.dataset.state === "open") return resolve(out);
          }
          if (performance.now() - t0 > limit) return resolve(out);
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [selector, opts.timeout ?? 3000, opts.text ?? ""] as const,
  );
}

/**
 * Every animation a sample saw is timed on a spring: `linear(...)`, the `--spring-*` tokens. sampleOpening resolves a
 * CSS animation's `linear()` timing function (which Chromium reports as plain `linear`) from the element's computed
 * style, so an ease-out transition or a stray `ease` still fails here.
 */
function expectSpringEasings(samples: Sample[]) {
  const seen = new Map<string, Set<string>>();
  for (const s of samples) s.easings.forEach((e, i) => seen.set(e, (seen.get(e) ?? new Set()).add(s.names[i] ?? "?")));
  for (const [e, names] of seen) expect(e.startsWith("linear("), `easing ${e} (${[...names].join("; ")})`).toBe(true);
  // A loop that runs beside the open (V3-01 › loop) still moves only transform and opacity.
  for (const l of samples.flatMap((s) => s.loops))
    for (const p of l.props) expect(["transform", "opacity"].includes(p), `loop ${l.name} animates ${p}`).toBe(true);
  // A count rolling beside the open (MO-ISL-6) is on its own tokens: in on a spring (snap), out on the fade (at most
  // --dur-fade, on --ease-exit or linear), and it moves only transform and opacity.
  for (const r of samples.flatMap((s) => s.rolls)) {
    for (const p of r.props) expect(["transform", "opacity"].includes(p), `rolling count ${r.name} animates ${p}`).toBe(true);
    if (r.easing.startsWith("linear(")) continue;
    expect(r.duration, `rolling count ${r.name} off a spring is the fade: at most 120 ms`).toBeLessThanOrEqual(120);
    expect(r.easing === "linear" || r.onExit, `rolling count ${r.name} off a spring is the fade (--ease-exit or linear), not ${r.easing}`).toBe(true);
  }
}

/**
 * T-MO-06 times a close 100 ms after an open with a page timer, so it starts from a quiet page: the live frames have
 * finished loading and ten frames in a row ran under 25 ms apart. Otherwise a busy main thread (the app booting beside
 * the editor, or a loaded machine) fires the timer late and the test measures that, not the surface.
 */
async function waitForQuietPage(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let quiet = 0;
        let last = performance.now();
        const t0 = last;
        const tick = () => {
          const now = performance.now();
          quiet = now - last < 25 ? quiet + 1 : 0;
          last = now;
          if (quiet >= 10 || now - t0 > 10_000) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

const COMPOSITOR = new Set(["transform", "opacity", "clip-path", "clipPath"]);

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  // V3-06 (#1089 P4): the rail and its panel are one island, editor-side, which carries the DOM contract.
  test("T-MO-05: the rail panel opens to data-state=open on glide, compositor-only", async ({ page }) => {
    await open(page);
    // Every state the panel takes, recorded as it is set (#1520): the samples below are one per animation frame, and
    // on a loaded runner the frames come so far apart that the whole opening can fall between two of them, so a
    // sample-only check of "it passes through opening" failed while the panel did pass through it.
    await page.evaluate(() => {
      const states: string[] = [];
      // And, the moment it turns opening, what it animates and on which motion: so the compositor-only and glide
      // checks below see the opening even when no animation frame fell inside it.
      const atOpening: { motion: string; props: string[] }[] = [];
      Object.assign(window, { __sideStates: states, __sideAtOpening: atOpening });
      const watch = (el: HTMLElement) =>
        new MutationObserver(() => {
          states.push(el.dataset.state ?? "");
          if (el.dataset.state !== "opening") return;
          const props = new Set<string>();
          for (const a of el.getAnimations({ subtree: true })) {
            const target = (a.effect as KeyframeEffect | null)?.target;
            if (target instanceof Element && target.closest(".ed-roll")) continue;
            if (a instanceof CSSTransition) props.add(a.transitionProperty);
            for (const k of (a.effect as KeyframeEffect | null)?.getKeyframes() ?? [])
              for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p)) props.add(p);
          }
          atOpening.push({ motion: el.dataset.motion ?? "", props: [...props] });
        }).observe(el, { attributes: true, attributeFilter: ["data-state"] });
      const side = document.querySelector<HTMLElement>('[data-testid="editor-side"]');
      if (side) return watch(side);
      // Not mounted yet: its first state is whatever it mounts with.
      const mo = new MutationObserver(() => {
        const el = document.querySelector<HTMLElement>('[data-testid="editor-side"]');
        if (!el) return;
        mo.disconnect();
        states.push(el.dataset.state ?? "");
        watch(el);
      });
      mo.observe(document.body, { childList: true, subtree: true });
    });
    const sampling = sampleOpening(page, '[data-testid="editor-side"]');
    await page.getByTestId("rail-screens").click();
    const samples = await sampling;
    expect(samples.length, "the panel was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    const states = await page.evaluate(() => (window as unknown as { __sideStates: string[] }).__sideStates);
    expect(states, "it passes through opening, then open").toEqual(expect.arrayContaining(["opening", "open"]));
    expect(states.indexOf("opening"), "opening comes before open").toBeLessThan(states.lastIndexOf("open"));
    const atOpening = await page.evaluate(() => (window as unknown as { __sideAtOpening: { motion: string; props: string[] }[] }).__sideAtOpening);
    for (const o of atOpening) {
      expect(o.motion, "on glide as it turns opening").toBe("glide");
      for (const p of o.props) expect(COMPOSITOR.has(p), `animated property ${p} as it turns opening`).toBe(true);
    }
    // The panel grows out of the rail: a surface that changes shape, so glide (V3-01 › The springs).
    for (const s of samples) expect(s.motion).toBe("glide");
    const props = new Set(samples.flatMap((s) => s.props));
    for (const p of props) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    // Any animation CSS still runs on it is timed on the glide spring, never an ease-out one-off.
    expectSpringEasings(samples);
    await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  });

  test("T-LS-14: opening Screens animates clip-path on editor-side with --spring-glide, never width", async ({ page }) => {
    await open(page);
    const seen = page.evaluate(
      () =>
        new Promise<{ props: string[]; easings: string[]; widths: number[] }>((resolve) => {
          const props = new Set<string>();
          const easings = new Set<string>();
          const widths: number[] = [];
          const t0 = performance.now();
          const tick = () => {
            const el = document.querySelector<HTMLElement>('[data-testid="editor-side"]');
            if (el) {
              widths.push(Math.round(el.getBoundingClientRect().width));
              for (const a of el.getAnimations()) {
                const eff = a.effect as KeyframeEffect | null;
                easings.add(String(eff?.getTiming().easing ?? ""));
                for (const k of eff?.getKeyframes() ?? [])
                  for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p)) props.add(p);
              }
              if (el.dataset.state === "open" && performance.now() - t0 > 50) return resolve({ props: [...props], easings: [...easings], widths });
            }
            if (performance.now() - t0 > 3000) return resolve({ props: [...props], easings: [...easings], widths });
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.getByTestId("rail-screens").click();
    const { props, easings, widths } = await seen;
    expect(props).toContain("clipPath");
    expect(props).not.toContain("width");
    const glide = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--spring-glide").trim());
    // linear() as its output values (a browser may serialize the stops with percentages).
    const values = (s: string) =>
      s
        .slice(s.indexOf("(") + 1, s.lastIndexOf(")"))
        .split(",")
        .map((p) => Number.parseFloat(p.trim()));
    const want = values(glide);
    const matches = easings
      .filter((e) => e.startsWith("linear("))
      .some((e) => {
        const v = values(e);
        return v.length === want.length && v.every((x, i) => Math.abs(x - want[i]!) < 0.002);
      });
    expect(matches, `an easing equal to --spring-glide (${glide}) among ${easings.join(" | ")}`).toBe(true);
    // The island is laid out at its full width from the first frame: the clip grows, the box never does.
    expect(new Set(widths.filter((w) => w > 50)).size).toBe(1);
  });

  test("T-MO-05: the inspector opens to data-state=open on glide, compositor-only, and leaves on the fade", async ({ page }) => {
    await open(page);
    const insp = page.getByTestId("editor-inspector");
    // V3-07 (T-INS-06): with nothing selected there is no sheet at all.
    await expect(insp).toHaveCount(0);
    const sampling = sampleOpening(page, '[data-testid="editor-inspector"]');
    await selectFrame(page);
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples.filter((x) => x.state)) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    expectSpringEasings(samples);
    // Esc clears the selection: the inspector leaves on the fade (closing, motion fade), then it is removed (V3-07
    // T-INS-06: the sheet leaves instead of staying mounted and hidden).
    await insp.evaluate((el) => {
      const seen: string[] = [];
      (window as unknown as { __inspSeen: string[] }).__inspSeen = seen;
      new MutationObserver(() => seen.push(`${el.dataset.state}/${el.dataset.motion}`)).observe(el, { attributes: true });
    });
    await page.keyboard.press("Escape");
    await expect(insp).toHaveCount(0);
    const seen = await page.evaluate(() => (window as unknown as { __inspSeen: string[] }).__inspSeen);
    expect(seen, "it passed through closing on the fade").toContain("closing/fade");
  });

  test("T-MO-05: the run stack opens to data-state=open on glide, compositor-only", async ({ page }) => {
    await open(page);
    // V3-09: ⌘J expands the run stack; its controls row is the surface that opens.
    const sampling = sampleOpening(page, '[data-testid="runs-controls"]');
    await page.keyboard.press("ControlOrMeta+j");
    const samples = await sampling;
    expect(samples.length, "the stack was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    expectSpringEasings(samples);
  });

  test("T-MO-06: closing the rail panel 100 ms after opening it never jumps, and it ends closed", async ({ page }) => {
    await open(page);
    await waitForQuietPage(page);
    // One evaluate: click the rail key at t0, click it again 100 ms later, and sample the panel's x on every frame
    // until it is gone.
    const xs = await page.evaluate(
      () =>
        new Promise<{ xs: number[]; last: string | null; closedAt: number }>((resolve) => {
          const xs: number[] = [];
          let last: string | null = null;
          let closedAt = -1;
          const key = () => document.querySelector<HTMLElement>('[data-testid="rail-screens"]');
          const t0 = performance.now();
          key()?.click();
          // A timer, not a frame count: the close lands 100 ms after the open click whatever the frame rate.
          setTimeout(() => {
            closedAt = performance.now() - t0;
            key()?.click();
          }, 100);
          const tick = () => {
            const el = document.querySelector<HTMLElement>('[data-testid="editor-panel"]');
            if (el) {
              xs.push(el.getBoundingClientRect().left);
              // V3-06: the island (editor-side) carries data-state; the panel inside it is revealed by its clip.
              last = document.querySelector<HTMLElement>('[data-testid="editor-side"]')?.dataset.state ?? null;
            }
            const now = performance.now();
            if ((closedAt >= 0 && !el) || now - t0 > 3000) return resolve({ xs, last, closedAt });
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    expect(xs.closedAt, "closed about 100 ms after the open click").toBeLessThan(150);
    expect(xs.xs.length).toBeGreaterThan(3);
    for (let i = 1; i < xs.xs.length; i++) {
      const jump = Math.abs((xs.xs[i] ?? 0) - (xs.xs[i - 1] ?? 0));
      expect(jump, `frame ${i}: x jumped ${jump} px`).toBeLessThanOrEqual(24);
    }
    // It ended closed: its last state was closing or closed, and it is unmounted.
    expect(["closing", "closed"]).toContain(xs.last);
    await expect(page.getByTestId("editor-panel")).toHaveCount(0);
  });

  test("T-MO-05: the composer card rises out of the capsule to data-state=open on glide, compositor-only", async ({ page }) => {
    await open(page);
    const box = page.getByTestId("composer-box");
    await expect(box).toHaveAttribute("data-state", "closed");
    const sampling = sampleOpening(page, '[data-testid="composer-box"]');
    await page.getByTestId("composer-input").focus();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    expectSpringEasings(samples);
    // At rest the FLIP is gone: no transform or clip left on the card.
    const rest = await box.evaluate((el) => ({
      t: el.style.transform,
      c: el.style.clipPath,
    }));
    expect(rest).toEqual({ t: "", c: "" });
  });

  test("T-MO-06: Esc 100 ms after focusing the composer never jumps, and the card ends closed", async ({ page }) => {
    await open(page);
    await waitForQuietPage(page);
    await expect(page.getByTestId("composer-box")).toHaveAttribute("data-state", "closed");
    type Edge = { top: number; x: number; t: number; state: string | null };
    const run = await page.evaluate(
      () =>
        new Promise<{
          rects: Edge[];
          last: string | null;
          escAt: number;
          sawOpening: boolean;
        }>((resolve) => {
          const rects: Edge[] = [];
          let last: string | null = null;
          let escAt = -1;
          let sawOpening = false;
          const input = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]');
          const t0 = performance.now();
          input?.focus();
          setTimeout(() => {
            escAt = performance.now() - t0;
            input?.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Escape",
                bubbles: true,
                cancelable: true,
              }),
            );
          }, 100);
          const tick = (frameAt: number) => {
            const el = document.querySelector<HTMLElement>('[data-testid="composer-box"]');
            if (el) {
              const r = el.getBoundingClientRect();
              last = el.dataset.state ?? null;
              rects.push({ top: r.top, x: r.left + r.width / 2, t: frameAt, state: last });
              if (last === "opening") sawOpening = true;
            }
            const now = performance.now();
            if ((escAt >= 0 && last === "closed") || now - t0 > 3000) return resolve({ rects, last, escAt, sawOpening });
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    expect(run.sawOpening, "the card was mid-flight when Esc landed").toBe(true);
    expect(run.escAt).toBeLessThan(150);
    // The card's x is its centre: it grows out of the capsule on both sides (440 to 720 px wide), so each edge alone
    // travels about 190 px and at the glide spring's peak speed (about 0.13 of the way per 60 Hz frame) a smooth edge
    // moves about 24 px a frame. A snap to the card (or back) moves the centre about 55 px and the top about 40 px in
    // one frame. A loaded runner paints every 30 to 100 ms, not every 16.7: the box still follows the spring, but one
    // sample then spans several 60 Hz frames (39 px in 99 ms seen on a smooth run, #1147). So a step may cover the
    // spring's peak speed for the frames that really passed, and never a snap's 45 px whatever the gap.
    for (let i = 1; i < run.rects.length; i++) {
      const a = run.rects[i - 1]!;
      const b = run.rects[i]!;
      const frames = Math.max(1, Math.round((b.t - a.t) / (1000 / 60)));
      for (const k of ["top", "x"] as const) {
        const jump = Math.abs(b[k] - a[k]);
        const most = Math.min(24 * frames, 45);
        expect(jump, `frame ${i} (${frames} at 60 Hz): ${k} jumped ${jump} px`).toBeLessThanOrEqual(most);
      }
    }
    // Esc mid-flight starts from where the box is: the centre keeps going the way it was going (the card's centre is
    // left of the capsule's) for the first closing frame, never springs back toward the capsule (a stale start rect).
    const turn = run.rects.findIndex((r) => r.state === "closing");
    expect(turn, "the card turned to closing").toBeGreaterThan(0);
    const beforeTurn = run.rects[turn - 1]!;
    const atTurn = run.rects[turn]!;
    expect(atTurn.x, "the first closing frame keeps the opening's way").toBeLessThanOrEqual(beforeTurn.x + 2);
    expect(run.last).toBe("closed");
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("T-MO-07: the rail panel still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    // V3-06 (T-LS-14 reduced): the island reaches open with only an opacity animation of at most 120 ms.
    const sampling = sampleOpening(page, '[data-testid="editor-side"]');
    await page.getByTestId("rail-screens").click();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      expect(s.props.filter((p) => p !== "opacity")).toEqual([]);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
    // No slide: the panel's inline transform stays empty all the way.
    await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
    const transform = await page.getByTestId("editor-panel").evaluate((el) => getComputedStyle(el).transform);
    expect(transform).toBe("none");
  });

  test("T-MO-07: the inspector still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-inspector"]');
    await selectFrame(page);
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples.filter((x) => x.state)) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
  });

  test("T-MO-07: the run stack still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    // V3-09: ⌘J expands the run stack; its controls row is the surface that opens.
    const sampling = sampleOpening(page, '[data-testid="runs-controls"]');
    await page.keyboard.press("ControlOrMeta+j");
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
  });

  test("T-MO-07: the composer card still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="composer-box"]');
    await page.getByTestId("composer-input").focus();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
    const transform = await page.getByTestId("composer-box").evaluate((el) => getComputedStyle(el).transform);
    expect(transform).toBe("none");
  });
});

// ---- #1089 P0 part 2b-iv-B: the selection ring on liquid.glide (V3-01 › glide, M1, M7, M8) ----

type RingSample = {
  transform: string;
  motion: string | null;
  props: string[];
  rings: number;
};

/**
 * Resolves once the element `selector` finds in the editor page has kept the same screen rect for 5 animation frames
 * in a row (or after 10 s), so a camera fit or the inspector's pan has finished moving it. Frames, not wall time: a
 * loaded runner draws fewer of them but the count still means "nothing moved" (#1699).
 */
function rectSettled(page: Page, selector: string) {
  return page.evaluate(
    (sel) =>
      new Promise<void>((resolve) => {
        let same = 0;
        let last = "";
        const t0 = performance.now();
        const tick = () => {
          const el = document.querySelector(sel);
          const r = el?.getBoundingClientRect();
          const now = r ? `${r.x},${r.y},${r.width},${r.height}` : "";
          same = now && now === last ? same + 1 : 0;
          last = now;
          if (same >= 5 || performance.now() - t0 > 10_000) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    selector,
  );
}

/**
 * Selects the first StatusPill on the Invoices frame (s2) from a click, as a person does. The pill is measured once the
 * frame has stopped moving, and the selection must be the pill itself (the ring names it); a click
 * that lands on its cell or row while the camera still moves is retried from a fresh measure (#1699: T-INS-15 read a
 * raw fill because the selection was the row, not the token-coloured pill).
 */
async function selectPill(page: Page) {
  const pill = page.frameLocator('[data-frame="s2"] iframe.ed-app').locator(".pill").first();
  const sel = page.getByTestId("editor-sel");
  await expect(pill).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    // A click that already landed on the pill is never clicked again (a second click would go into the pill).
    if ((await sel.count()) === 1 && /StatusPill|span/.test((await sel.getAttribute("data-name")) ?? "")) return;
    await rectSettled(page, '[data-frame="s2"] iframe.ed-app');
    const b = (await pill.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await expect(page.getByTestId("editor-hover")).toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await expect(sel).toHaveAttribute("data-name", /StatusPill|span/, { timeout: 5000 });
  }).toPass({ timeout: 20_000 });
  await expect(sel).toHaveCount(1);
  // The inspector's camera move (if any) settles before the walk: the ring stops moving with the canvas under it.
  await rectSettled(page, '[data-testid="editor-sel"]');
}

/** Samples the ring on every animation frame for `ms`: its inline transform, data-motion and CSS animations. */
function sampleRing(page: Page, ms: number): Promise<RingSample[]> {
  return page.evaluate(
    (ms) =>
      new Promise<RingSample[]>((resolve) => {
        const out: RingSample[] = [];
        const t0 = performance.now();
        const tick = () => {
          const el = document.querySelector<HTMLElement>('[data-glide="sel-ring"]');
          if (el) {
            const props = new Set<string>();
            for (const a of el.getAnimations({ subtree: true })) {
              if (a instanceof CSSTransition) props.add(a.transitionProperty);
              for (const k of (a.effect as KeyframeEffect | null)?.getKeyframes() ?? []) {
                for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p)) props.add(p);
              }
            }
            out.push({
              transform: el.style.transform,
              motion: el.dataset.motion ?? null,
              props: [...props],
              rings: document.querySelectorAll('[data-glide="sel-ring"]').length,
            });
          }
          if (performance.now() - t0 > ms) return resolve(out);
          requestAnimationFrame(tick);
        };
        tick();
      }),
    ms,
  );
}

test.describe("selection ring glide, motion on (2b-iv-B)", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-MO-05: one sel-ring marker glides to the parent on snap, transform only, through the frames between", async ({ page }) => {
    await open(page);
    await selectPill(page);
    const before = await page.getByTestId("editor-sel").evaluate((el) => el.style.transform);
    const sampling = sampleRing(page, 900);
    await page.keyboard.press("Shift+Enter");
    const samples = await sampling;
    const after = samples.at(-1)!.transform;
    expect(after, "the ring moved to the parent").not.toBe(before);
    for (const s of samples) {
      expect(s.rings, "exactly one sel-ring marker").toBe(1);
      expect(s.motion).toBe("snap");
      for (const p of s.props) expect(COMPOSITOR.has(p), `ring animates ${p}`).toBe(true);
      expect(s.transform, "translate and scale 1 only").toMatch(/^translate\([^)]*\)( scale\(1, 1\))?$/);
    }
    // It travelled: positions between the old place and the new one, not one jump.
    const between = new Set(samples.map((s) => s.transform).filter((t) => t !== before && t !== after));
    expect(between.size, "in-between frames of the glide").toBeGreaterThanOrEqual(4);
  });
});

test.describe("selection ring glide, reduced motion (2b-iv-B)", () => {
  test.use({ reducedMotion: "reduce" });

  test("T-MO-07: the ring moves to the parent at once, with no animation", async ({ page }) => {
    await open(page);
    await selectPill(page);
    const before = await page.getByTestId("editor-sel").evaluate((el) => el.style.transform);
    const sampling = sampleRing(page, 500);
    await page.keyboard.press("Shift+Enter");
    const samples = await sampling;
    const after = samples.at(-1)!.transform;
    expect(after).not.toBe(before);
    const between = new Set(samples.map((s) => s.transform).filter((t) => t !== before && t !== after));
    expect(between.size, "no in-between frames under reduced motion").toBe(0);
    for (const s of samples) expect(s.props).toEqual([]);
  });
});

// P0 part 2b-iv-A (#1089): a menu (the frame menu) and History (the Sheet) on liquid. Kept apart from the blocks above
// so the parts of #1089 that land beside it merge cleanly.

/** Opens frame s1's menu with a right-click on its header (the ⋯ chip hides until hover). */
async function openFrameMenu(page: Page) {
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .click({ button: "right", position: { x: 24, y: 10 } });
}

/**
 * One evaluate: ⇧H opens History; t0 is the moment the sheet is in the DOM (React mounts it after the key, and on a
 * busy page that mount alone can outlast 100 ms), its Close is pressed 100 ms after t0, and History's left and top are
 * sampled on every frame until it is gone (or 3 s from the key).
 */
function historyOpenThenClose(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{
        xs: number[];
        ys: number[];
        last: string | null;
        closedAt: number;
        stateAtClose: string | null;
      }>((resolve) => {
        const xs: number[] = [];
        const ys: number[] = [];
        let last: string | null = null;
        let closedAt = -1;
        let stateAtClose: string | null = null;
        let t0 = -1;
        const sheet = () => document.querySelector<HTMLElement>('[data-testid="editor-inspector"][data-slot="history"]');
        const start = performance.now();
        // A MutationObserver fires right after the commit that mounts the sheet, before the next frame.
        const mounted = new MutationObserver(() => {
          if (!sheet() || t0 >= 0) return;
          mounted.disconnect();
          t0 = performance.now();
          setTimeout(() => {
            closedAt = performance.now() - t0;
            stateAtClose = sheet()?.dataset.state ?? null;
            document.querySelector<HTMLElement>('[data-testid="history-close"]')?.click();
          }, 100);
        });
        mounted.observe(document.body, { childList: true, subtree: true });
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "H",
            code: "KeyH",
            shiftKey: true,
            bubbles: true,
          }),
        );
        const tick = () => {
          const el = document.querySelector<HTMLElement>('[data-testid="editor-inspector"][data-slot="history"]');
          if (el) {
            const r = el.getBoundingClientRect();
            xs.push(r.left);
            ys.push(r.top);
            last = el.dataset.state ?? null;
          }
          if ((closedAt >= 0 && !el) || performance.now() - start > 3000) {
            mounted.disconnect();
            return resolve({ xs, ys, last, closedAt, stateAtClose });
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

test.describe("motion on: a menu and History (2b-iv-A)", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-MO-05: the frame menu unfolds to data-state=open on glide, compositor-only", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-frame-menu"]');
    await openFrameMenu(page);
    const samples = await sampling;
    expect(samples.length, "the menu was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    // Menus and popovers unfolding are glide (V3-01 › The springs).
    for (const s of samples) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    expectSpringEasings(samples);
    // Still a working menu: its first item has focus, and Esc closes it.
    await expect(page.getByTestId("editor-frame-menu").getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-frame-menu")).toHaveCount(0);
  });

  test("T-MO-05: History takes its slot to data-state=open on glide, compositor-only, and leaves on the fade", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-inspector"][data-slot="history"]');
    await page.keyboard.press("Shift+H");
    const samples = await sampling;
    expect(samples.length, "History was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    // The sheet moves on glide. The one other animation allowed inside it is the shared fade on its changes column (a
    // crossfade of content that changes in place: V3-01 › The springs, fade): an opacity-only CSS animation (its effect
    // timing reads linear; --ease-exit rides on its keyframes) of at most --dur-fade. The props check above holds it to
    // the compositor.
    for (const s of samples)
      s.easings.forEach((e, i) => {
        if (e.startsWith("linear(")) return;
        expect(e, "a non-spring animation is the fade").toBe("linear");
        expect(s.durations[i]).toBeLessThanOrEqual(120);
        expect(s.transformKeyframe, "the fade moves nothing").toBe(false);
      });
    // Record every data-state / data-motion the sheet takes from Esc until it unmounts: the exit is ~120 ms, too short
    // to poll for from outside the page.
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="editor-inspector"][data-slot="history"]');
      const seen: string[] = [];
      (window as unknown as { __histExit: string[] }).__histExit = seen;
      if (!el) return;
      new MutationObserver(() => seen.push(`${el.dataset.state}/${el.dataset.motion}`)).observe(el, {
        attributes: true,
        attributeFilter: ["data-state", "data-motion"],
      });
    });
    const sheet = page.locator('[data-testid="editor-inspector"][data-slot="history"]');
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    const exit = await page.evaluate(() => (window as unknown as { __histExit: string[] }).__histExit);
    expect(exit, "it leaves closing on the fade").toContain("closing/fade");
  });

  test("T-MO-06: closing History 100 ms after opening it never jumps, and it ends closed", async ({ page }) => {
    await open(page);
    await waitForQuietPage(page);
    const r = await historyOpenThenClose(page);
    expect(r.closedAt, "Close pressed").toBeGreaterThanOrEqual(0);
    expect(r.closedAt, "closed about 100 ms after opening").toBeLessThan(150);
    // The close interrupts the enter: History was still opening when Close was pressed.
    expect(r.stateAtClose, "History was mid-flight at the close").toBe("opening");
    expect(r.xs.length).toBeGreaterThan(3);
    for (let i = 1; i < r.xs.length; i++) {
      const jump = Math.max(Math.abs((r.xs[i] ?? 0) - (r.xs[i - 1] ?? 0)), Math.abs((r.ys[i] ?? 0) - (r.ys[i - 1] ?? 0)));
      expect(jump, `frame ${i}: moved ${jump} px`).toBeLessThanOrEqual(24);
    }
    expect(["closing", "closed"]).toContain(r.last);
    await expect(page.locator('[data-testid="editor-inspector"][data-slot="history"]')).toHaveCount(0);
  });
});

test.describe("reduced motion: a menu and History (2b-iv-A)", () => {
  test.use({ reducedMotion: "reduce" });

  test("T-MO-07: the frame menu still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-frame-menu"]');
    await openFrameMenu(page);
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
    const transform = await page.getByTestId("editor-frame-menu").evaluate((el) => getComputedStyle(el).transform);
    expect(transform).toBe("none");
  });

  test("T-MO-07: History still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-inspector"][data-slot="history"]');
    await page.keyboard.press("Shift+H");
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
    const transform = await page.locator('[data-testid="editor-inspector"][data-slot="history"]').evaluate((el) => getComputedStyle(el).transform);
    expect(transform).toBe("none");
  });
});

// ---- #1089 P0 final tail (2b-v): T-MO-07's aura, a toast on soft, the frame menu's exit, every sheet on liquid ----

const RUN_REL = "src/billing/InvoiceTable.tsx";

/** Ctrl-clicks the demo's "Status" table header in frame s2 (/invoices) so the overlay selects it (editor-runs' way). */
async function selectStatusHeader(page: Page) {
  const frame = page.locator('[data-frame="s2"] iframe.ed-app');
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const th = frame.contentFrame().locator("th", { hasText: "Status" }).first();
  await expect(th).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    const f = await frame.evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await th.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
    const at = {
      x: f.x + (r.x + r.width / 2) * f.k,
      y: f.y + (r.y + r.height / 2) * f.k,
    };
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.move(at.x + 1, at.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("Control");
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "th", { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
}

/** Sends a prompt on the "Status" header, as the composer does (editor-runs' `send`). */
async function sendOnStatus(page: Page, prompt: string) {
  const lines = readFileSync(join(app, RUN_REL), "utf8").split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes("<th") && l.includes("Status")) + 1;
  expect(at).toBeGreaterThan(0);
  const selection = {
    src: `${RUN_REL}:${at}:11`,
    component: "InvoiceTable",
    tag: "th",
    text: "Status",
  };
  await page.evaluate(([prompt, selection]) => window.dispatchEvent(new CustomEvent("inspa:prompt", { detail: { prompt, selection } })), [
    prompt,
    selection,
  ] as const);
}

/** Holds a run on the "Status" header while `whileHeld` runs, then lets it land. */
async function heldRun(page: Page, prompt: string, whileHeld: () => Promise<void>) {
  hold!.hold();
  try {
    await open(page);
    await selectStatusHeader(page);
    await sendOnStatus(page, prompt);
    await expect(page.getByTestId("editing-live")).toHaveAttribute("data-state", "open", {
      timeout: 5000,
    });
    await whileHeld();
  } finally {
    hold!.release();
  }
}

/** Records every data-state / data-motion (and inert) `selector` takes from now until it unmounts, under `key`. */
async function recordExit(page: Page, selector: string, key: string) {
  await page.evaluate(
    ([sel, key]) => {
      const el = document.querySelector<HTMLElement>(sel);
      const seen: string[] = [];
      (window as unknown as Record<string, string[]>)[key] = seen;
      if (!el) return;
      new MutationObserver(() => seen.push(`${el.dataset.state}/${el.dataset.motion}/${el.inert}`)).observe(el, {
        attributes: true,
        attributeFilter: ["data-state", "data-motion"],
      });
    },
    [selector, key] as const,
  );
}

const recorded = (page: Page, key: string) => page.evaluate((key) => (window as unknown as Record<string, string[]>)[key] ?? [], key);

test.describe("motion on: a toast, the frame menu's exit, the other sheets (2b-v)", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-MO-05: a toast (Copy link) arrives on soft, compositor-only, to data-state=open", async ({ page }) => {
    test.setTimeout(180_000);
    // V3-09 took the landed toast away (the run's own line says it), so the toast here is the project menu's Copy link
    // ("Link copied", or "Couldn't copy the link" where the clipboard is shut); the welcome toast is left out.
    await open(page);
    await page.getByTestId("editor-project").click();
    const sampling = sampleOpening(page, '[data-testid="editor-toast"]', { timeout: 60_000, text: "link" });
    await page.getByTestId("project-menu-copy").click();
    const samples = await sampling;
    expect(samples.length, "the toast was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    // A toast arrives on its own: soft (V3-01 › The springs).
    for (const s of samples) expect(s.motion).toBe("soft");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    expectSpringEasings(samples);
  });

  test("M4: the frame menu leaves on the 120 ms fade (closing, inert), then unmounts", async ({ page }) => {
    await open(page);
    await openFrameMenu(page);
    const menu = page.getByTestId("editor-frame-menu");
    await expect(menu).toHaveAttribute("data-state", "open");
    await recordExit(page, '[data-testid="editor-frame-menu"]', "__menuExit");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    expect(await recorded(page, "__menuExit"), "it leaves closing on the fade, taking no input").toContain("closing/fade/true");
  });

  test("T-MO-05: another sheet (Keyboard shortcuts) enters on glide, compositor-only, and leaves on the fade", async ({ page }) => {
    await open(page);
    await page.mouse.click(720, 450);
    const sampling = sampleOpening(page, '[data-testid="editor-shortcuts-sheet"]');
    await page.keyboard.press("?");
    const samples = await sampling;
    expect(samples.length, "the sheet was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    expectSpringEasings(samples);
    await recordExit(page, '[data-testid="editor-shortcuts-sheet"]', "__sheetExit");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-shortcuts-sheet")).toHaveCount(0);
    expect(
      (await recorded(page, "__sheetExit")).map((s) => s.split("/").slice(0, 2).join("/")),
      "it leaves closing on the fade",
    ).toContain("closing/fade");
  });
});

test.describe("reduced motion: the agent aura, a toast, another sheet (2b-v)", () => {
  test.use({ reducedMotion: "reduce" });

  test("T-MO-07: a held run's aura has animation-name none and still glows (M8); a toast reaches open on the fade", async ({ page }) => {
    test.setTimeout(180_000);
    await heldRun(page, "Aura holds still", async () => {
      const aura = page.getByTestId("editing-live");
      await expect(aura).toHaveAttribute("data-state", "open");
      const look = await aura.evaluate((n) => ({
        name: getComputedStyle(n).animationName,
        before: getComputedStyle(n, "::before").animationName,
        glow: getComputedStyle(n).boxShadow,
        bloom: getComputedStyle(n, "::before").boxShadow,
      }));
      // V3-01 T-MO-07: the aura has animation-name none (the box and its blooms); M8: loops stop, a still glow stays.
      expect(look.name).toBe("none");
      expect(look.before).toBe("none");
      expect(look.glow).not.toBe("none");
      expect(look.bloom).not.toBe("none");
    });
    await expect(page.getByTestId("runs-stack")).not.toHaveAttribute("data-landed", "0", { timeout: 60_000 });
    await expect(page.getByTestId("editing-live")).toHaveAttribute("data-state", "closed");
    // V3-09 took the landed toast away; the toast here is the project menu's Copy link.
    await page.getByTestId("editor-project").click();
    const sampling = sampleOpening(page, '[data-testid="editor-toast"]', { timeout: 60_000, text: "link" });
    await page.getByTestId("project-menu-copy").click();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
  });

  test("T-MO-07: another sheet (Keyboard shortcuts) still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    await page.mouse.click(720, 450);
    const sampling = sampleOpening(page, '[data-testid="editor-shortcuts-sheet"]');
    await page.keyboard.press("?");
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
    const transform = await page.getByTestId("editor-shortcuts-sheet").evaluate((el) => getComputedStyle(el).transform);
    expect(transform).toBe("none");
  });
});

type ExitSpan = { seen: string[]; closingMs: number | null; atClosing: Record<string, number> };

/**
 * Watches the surface `selector` until it leaves the DOM (or `timeout` ms): the states it passed through (state,
 * motion, whether it takes input), how long it stayed connected after it began closing, and how many elements each of
 * `probe`'s selectors matched when it began closing. Awaited before the key or timer that closes the surface, so the
 * watch is in place first; the returned function waits for the result.
 */
async function exitSpan(page: Page, selector: string, probe: string[] = [], timeout = 10_000): Promise<() => Promise<ExitSpan>> {
  await page.evaluate(
    ([sel, probe, timeout]) => {
      const w = window as unknown as { __exit?: Promise<ExitSpan> };
      w.__exit = new Promise<ExitSpan>((resolve) => {
        const el = document.querySelector<HTMLElement>(sel);
        const seen: string[] = [];
        const atClosing: Record<string, number> = {};
        if (!el) return resolve({ seen, closingMs: null, atClosing });
        let closingAt: number | null = null;
        const finish = () => {
          obs.disconnect();
          clearTimeout(timer);
          resolve({ seen, closingMs: closingAt === null ? null : performance.now() - closingAt, atClosing });
        };
        const obs = new MutationObserver(() => {
          const s = `${el.dataset.state}/${el.dataset.motion}/${el.closest("[inert]") !== null}`;
          if (seen.at(-1) !== s) seen.push(s);
          if (el.dataset.state === "closing" && closingAt === null) {
            closingAt = performance.now();
            for (const p of probe) atClosing[p] = document.querySelectorAll(p).length;
          }
          if (!el.isConnected) finish();
        });
        obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state", "data-motion", "inert"] });
        const timer = setTimeout(finish, timeout);
      });
    },
    [selector, probe, timeout] as const,
  );
  return () => page.evaluate(() => (window as unknown as { __exit: Promise<ExitSpan> }).__exit);
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test.describe(`${reducedMotion === "reduce" ? "reduced motion" : "motion on"}: every surface leaves on the 120 ms fade (P0 last bits)`, () => {
    test.use({ reducedMotion });

    test("M4/M8: a sheet (Keyboard shortcuts) leaves closing on the fade, inert, and stays through it", async ({ page }) => {
      await open(page);
      await page.mouse.click(720, 450);
      await page.keyboard.press("?");
      const sheet = page.getByTestId("editor-shortcuts-sheet");
      await expect(sheet).toHaveAttribute("data-state", "open");
      const span = await exitSpan(page, '[data-testid="editor-shortcuts-sheet"]');
      await page.keyboard.press("Escape");
      const { seen, closingMs } = await span();
      expect(seen, "it leaves closing on the fade, taking no input").toContain("closing/fade/true");
      // Reduced motion used to unmount it at once; it now stays for the fade (SHEET_CLOSE_MS, 140 ms) like motion on.
      expect(closingMs, "it stays on screen through the fade").toBeGreaterThanOrEqual(100);
      await expect(sheet).toHaveCount(0);
    });

    test("M4/M8: the frame menu leaves closing on the fade, inert, and stays through it", async ({ page }) => {
      await open(page);
      await openFrameMenu(page);
      const menu = page.getByTestId("editor-frame-menu");
      await expect(menu).toHaveAttribute("data-state", "open");
      const span = await exitSpan(page, '[data-testid="editor-frame-menu"]');
      await page.keyboard.press("Escape");
      const { seen, closingMs } = await span();
      expect(seen).toContain("closing/fade/true");
      expect(closingMs).toBeGreaterThanOrEqual(100);
      await expect(menu).toHaveCount(0);
    });

    test("M4: a toast leaves on the fade when its time is up (closing, inert, its own test id), then goes", async ({ page }) => {
      test.setTimeout(60_000);
      await open(page);
      // The first-run welcome toast (C01) stays 5 s, then its timer drops it.
      const toast = page.getByTestId("editor-toast").filter({ hasText: "Welcome to inspa" });
      await expect(toast).toHaveAttribute("data-state", "open");
      const span = await exitSpan(
        page,
        '[data-testid="editor-toast"]',
        ['[data-testid="editor-toasts"]', '[data-testid="editor-toast"]', '[data-testid="editor-toast-leaving"][aria-hidden="true"]'],
        15_000,
      );
      const { seen, closingMs, atClosing } = await span();
      expect(seen, "it leaves closing on the fade, taking no input").toContain("closing/fade/true");
      expect(closingMs, "it stays on screen through the fade").toBeGreaterThanOrEqual(100);
      // While it fades the stack still stands (it does not vanish mid-fade), it is hidden from assistive tech under its
      // own test id, and nothing else is an editor-toast.
      expect(atClosing).toEqual({
        '[data-testid="editor-toasts"]': 1,
        '[data-testid="editor-toast"]': 0,
        '[data-testid="editor-toast-leaving"][aria-hidden="true"]': 1,
      });
      await expect(page.getByTestId("editor-toast-leaving")).toHaveCount(0);
      await expect(page.getByTestId("editor-toasts")).toHaveCount(0);
    });
  });
}

// T-INS-15 (master doc › V3-07 Inspector, MO-INS-4, MO-INS-7, MO-INS-11): unfolding a section animates clip-path, never
// height; the token picker grows on the glide spring; the tabs' thumb glides on snap. liquid and the fold drive these on
// requestAnimationFrame with inline styles, so the samples read the inline clip-path and data-motion each frame.
test.describe("V3-07 inspector motion, motion on (T-INS-15)", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-INS-15: a section unfolds by clip-path at a fixed height; the picker opens on glide; the tab thumb glides on snap", async ({ page }) => {
    await open(page);
    await selectPill(page);
    const insp = page.getByTestId("editor-inspector");
    await expect(insp).toHaveAttribute("data-state", "open");
    const head = page.getByTestId("editor-design-type-head");
    await expect(head).toBeVisible({ timeout: 15_000 });
    if ((await head.getAttribute("aria-expanded")) === "true") {
      await head.click();
      await expect(page.getByTestId("editor-design-type").locator("[data-fold-body]")).toHaveAttribute("data-state", "closed");
    }
    // Unfold Type and sample its body every frame until it is open.
    const sampling = page.evaluate(
      () =>
        new Promise<Array<{ state: string; clip: string; height: number; motion: string }>>((resolve) => {
          const out: Array<{ state: string; clip: string; height: number; motion: string }> = [];
          const t0 = performance.now();
          const tick = () => {
            const body = document.querySelector<HTMLElement>('[data-testid="editor-design-type"] [data-fold-body]');
            if (body && !body.hidden)
              out.push({ state: body.dataset.state ?? "", clip: body.style.clipPath, height: body.offsetHeight, motion: body.dataset.motion ?? "" });
            if ((body?.dataset.state === "open" && out.length > 1) || performance.now() - t0 > 10_000) return resolve(out);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await head.click();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    const moving = samples.filter((s) => s.state === "opening");
    expect(moving.length, "it was sampled while it opened").toBeGreaterThan(2);
    expect(
      moving.some((s) => /^inset\(/.test(s.clip)),
      "the reveal is a clip-path",
    ).toBe(true);
    expect(new Set(moving.map((s) => s.height)).size, "its height never animates").toBe(1);
    for (const s of moving) expect(s.motion).toBe("glide");

    // The tabs' thumb glides to Code on snap.
    const thumb = insp.locator('[role="tablist"] [data-glide="seg-thumb"]');
    await page.getByTestId("editor-inspector-tab-code").click();
    await expect(thumb).toHaveAttribute("data-motion", "snap");
    await page.getByTestId("editor-inspector-tab-design").click();
    await expect(thumb).toHaveAttribute("data-motion", "snap");

    // The picker grows out of the fill field on glide and reaches open.
    const colour = page.getByTestId("editor-design-colour-head");
    if ((await colour.getAttribute("aria-expanded")) !== "true") await colour.click();
    await expect(page.getByTestId("editor-design-colour").locator("[data-fold-body]")).toHaveAttribute("data-state", "open");
    await expect(page.getByTestId("editor-field-fill")).toHaveAttribute("data-token", /^--color-/);
    const picking = page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const seen: string[] = [];
          const t0 = performance.now();
          const tick = () => {
            const el = document.querySelector<HTMLElement>('[data-testid="editor-tokpick"]');
            if (el) seen.push(`${el.dataset.state}/${el.dataset.motion}`);
            if (el?.dataset.state === "open" || performance.now() - t0 > 10_000) return resolve(seen);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.getByTestId("editor-field-fill").locator("input").click();
    const seen = await picking;
    expect(seen, seen.join(" ")).toContain("opening/glide");
    expect(seen.at(-1)).toBe("open/glide");
  });
});

// ---- #1089 P1 (V3-05 Islands): T-ISL-13, the project menu on liquid ----
test.describe("motion on: the project menu (V3-05 T-ISL-13)", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-ISL-13: the project menu grows from its button on glide, compositor-only, and leaves on the fade", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="project-menu"]');
    // Its inline pose while it opens: liquid writes transform and opacity every frame (from scale .96 to rest).
    const poses = page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const seen: string[] = [];
          const t0 = performance.now();
          const tick = () => {
            const el = document.querySelector<HTMLElement>('[data-testid="project-menu"]');
            if (el?.style.transform) seen.push(el.style.transform);
            if (el?.dataset.state === "open" || performance.now() - t0 > 3000) return resolve(seen);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.getByTestId("editor-project").click();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    expectSpringEasings(samples);
    const seen = await poses;
    expect(seen.length, "it moved over several frames").toBeGreaterThan(2);
    expect(seen[0]).toMatch(/scale\(0\.9\d*, 0\.9\d*\)/);
    // It leaves closing on the fade, inert, stays through it, and gives focus back to its button.
    const span = await exitSpan(page, '[data-testid="project-menu"]');
    await page.keyboard.press("Escape");
    const { seen: states, closingMs } = await span();
    expect(states).toContain("closing/fade/true");
    expect(closingMs).toBeGreaterThanOrEqual(100);
    await expect(page.getByTestId("project-menu")).toHaveCount(0);
    await expect(page.getByTestId("editor-project")).toBeFocused();
  });
});

// ---- #1089 P7b (V3-09 Runs): T-RN-16, line <-> card morph + interruption <= 24 px ----
test.describe("motion on: run line to card morph and interruption (V3-09 T-RN-16)", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-RN-16: line <-> card morphs touch only compositor props; folding 100 ms after open never jumps > 24 px", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    hold!.hold();
    try {
      await selectStatusHeader(page);
      await sendOnStatus(page, "Morph check step");
      const card = page.getByTestId("runs-stack").getByTestId("run-card").first();
      await expect(card).toBeVisible({ timeout: 5000 });
      const title = card.getByTestId("run-line-title");
      // Track the top edge and the active animations across the open and the quick fold. Reading the animations'
      // keyframes is the expensive part, so it runs every fourth frame (a heavy loop of its own would starve the very
      // frames it measures).
      //
      // The top edge is read once per frame after every rAF callback has run (a ResizeObserver on a probe this loop
      // resizes each frame fires after the frame's layout), stamped with that frame's time: liquid writes the transform
      // in its own rAF callback, which may run before or after this one, so a read inside rAF can see the spring one
      // frame late and pin the move of a 64 ms frame on a 16 ms gap (34.5 px "in 16.6 ms" under 4x CPU throttling;
      // 26.3 px in 50 ms and 31.8 px in 150 ms on main-e2e 48734236799, #1131), and a read in a task after the frame
      // can be starved past several frames on a loaded machine.
      const tracking = page.evaluate(
        () =>
          new Promise<{ samples: { t: number; top: number; h: number; esc: boolean }[]; props: string[]; easings: string[] }>((resolve) => {
            const samples: { t: number; top: number; h: number; esc: boolean }[] = [];
            const props = new Set<string>();
            const easings = new Set<string>();
            const t0 = performance.now();
            let escAt = -1;
            const onKey = (e: KeyboardEvent) => {
              if (e.key === "Escape" && escAt < 0) escAt = performance.now();
            };
            document.addEventListener("keydown", onKey, true);
            const query = () => document.querySelector<HTMLElement>('[data-testid="runs-stack"] [data-testid="run-card"]');
            let frameAt = -1;
            const probe = document.createElement("div");
            probe.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;visibility:hidden";
            document.body.append(probe);
            const ro = new ResizeObserver(() => {
              const c = query();
              if (!c || frameAt < 0 || samples.at(-1)?.t === frameAt) return;
              const r = c.getBoundingClientRect();
              samples.push({ t: frameAt, top: r.top, h: r.height, esc: escAt >= 0 });
            });
            ro.observe(probe);
            let n = 0;
            const tick = (now: number) => {
              frameAt = now;
              probe.style.width = probe.style.width === "1px" ? "2px" : "1px";
              const c = query();
              if (c && n++ % 4 === 0) {
                for (const a of c.getAnimations({ subtree: true })) {
                  const eff = a.effect as KeyframeEffect | null;
                  if (!eff) continue;
                  easings.add(eff.getTiming().easing ?? "");
                  for (const kf of eff.getKeyframes()) {
                    for (const k of Object.keys(kf)) {
                      if (k !== "offset" && k !== "easing" && k !== "composite" && k !== "computedOffset") props.add(k);
                    }
                  }
                }
              }
              // Until the fold has settled back into the line (liquid marks it open again at rest), however slow
              // the machine is.
              const wall = performance.now();
              const settled = escAt >= 0 && wall - escAt > 300 && c?.dataset.state === "open";
              if (settled || wall - t0 > 30_000) {
                document.removeEventListener("keydown", onKey, true);
                return setTimeout(() => {
                  ro.disconnect();
                  probe.remove();
                  resolve({ samples, props: [...props], easings: [...easings] });
                }, 50);
              }
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }),
      );
      // Fold it 100 ms into the open, counted in the page from the press and only once the open has visibly started
      // (#1520): a 100 ms wait in the test process measured the runner's load instead, and on a loaded runner Esc
      // landed before the page had drawn a single frame of the open, so the card never grew and there was no
      // interruption to check.
      await page.evaluate(() => {
        const w = window as unknown as { __pressAt?: number };
        delete w.__pressAt;
        document.addEventListener("pointerdown", () => (w.__pressAt = performance.now()), { capture: true, once: true });
      });
      await title.click();
      await page.waitForFunction(
        () => {
          const at = (window as unknown as { __pressAt?: number }).__pressAt;
          const c = document.querySelector<HTMLElement>('[data-testid="runs-stack"] [data-testid="run-card"]');
          return at !== undefined && performance.now() - at >= 100 && !!c && c.getBoundingClientRect().height > 60;
        },
        undefined,
        { polling: "raf", timeout: 10_000 },
      );
      await page.keyboard.press("Escape");
      const res = await tracking;
      for (const p of res.props) expect(COMPOSITOR.has(p), `animated prop ${p}`).toBe(true);
      // It really grew (40 px line to its card, about 118 px) and then folded back into the line.
      const tallest = Math.max(...res.samples.map((s) => s.h));
      expect(tallest, "the line grew into its card").toBeGreaterThan(60);
      expect(
        res.samples.some((s) => s.esc),
        "Esc landed while tracking",
      ).toBe(true);
      expect(res.samples.at(-1)!.h, "it folded back into the line").toBeLessThan(60);
      // V3-01 T-MO-06 (which T-RN-16 names): never more than 24 px between two rAF samples, that is per 60 Hz frame.
      // A loaded runner paints every 30 to 150 ms, and the spring keeps moving through the gap: at the glide spring's
      // peak speed (about 600 px/s over this 78 px travel) a smooth top edge moves about 10 px a 60 Hz frame, and at
      // most about 38 px in one paint (liquid integrates at most 64 ms a frame, MAX_DT). A snap moves it the whole way
      // at once: 78 px opening or folding without the FLIP, 50 to 70 px folding back from a stale line rect. So a step
      // may cover 24 px for each 60 Hz frame that really passed, and never 45 px whatever the gap (as #1306 did for
      // the composer's T-MO-06).
      for (let i = 1; i < res.samples.length; i++) {
        const a = res.samples[i - 1]!;
        const b = res.samples[i]!;
        const frames = Math.max(1, Math.round((b.t - a.t) / (1000 / 60)));
        const jump = Math.abs(b.top - a.top);
        const most = Math.min(24 * frames, 45);
        expect(jump, `sample ${i}: top moved ${jump.toFixed(1)} px in ${(b.t - a.t).toFixed(1)} ms`).toBeLessThanOrEqual(most);
      }
      await page.keyboard.press("ControlOrMeta+Period");
    } finally {
      hold!.release();
    }
  });
});
