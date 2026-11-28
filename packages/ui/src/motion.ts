/**
 * Motion helpers (Ink v8, change list J) that CSS alone can't do: the prototype's sparkle burst when a handoff lands.
 * Nothing moves when the viewer asked for reduced motion.
 *
 * docs/polish.md (#25): these one-offs use the WAAPI with the motion tokens below, which mirror tokens.css, and they
 * move only transform and opacity (nothing re-lays out).
 */

/** The motion tokens' durations in ms, as tokens.css defines them (--dur-*). */
export const DUR = { instant: 0, 1: 80, 2: 140, 3: 220, 4: 320, settle: 600 } as const;
/** The motion tokens' curves, as tokens.css defines them (--ease-*): one easing family. */
export const EASE = {
  out: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  inOut: "cubic-bezier(0.65, 0, 0.35, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
} as const;
/** The hand-off spark burst: the one celebration, 900 ms ease-out (docs/polish.md). */
export const BURST_MS = 900;
const reduced = () => {
  try {
    return typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return true;
  }
};

/** `n` spark discs fly out from (x, y) in screen pixels, spin and fall away (the prototype's burst()). */
export function burst(x: number, y: number, n = 12): void {
  if (reduced() || typeof document === "undefined") return;
  for (let i = 0; i < n; i++) {
    const s = document.createElement("div");
    s.className = i % 3 ? "ip-spk" : "ip-spk ip-spk--lg";
    s.setAttribute("aria-hidden", "true");
    s.appendChild(document.createElement("i"));
    document.body.appendChild(s);
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
    const d = 70 + Math.random() * 90;
    if (typeof s.animate !== "function") {
      s.remove();
      continue;
    }
    s.animate(
      [
        { transform: `translate(${x}px,${y}px) scale(.2) rotate(0deg)`, opacity: 1 },
        { transform: `translate(${x + Math.cos(a) * d}px,${y + Math.sin(a) * d}px) scale(1) rotate(${90 + Math.random() * 90}deg)`, opacity: 1, offset: 0.7 },
        { transform: `translate(${x + Math.cos(a) * d * 1.1}px,${y + Math.sin(a) * d * 1.1 + 12}px) scale(.4) rotate(200deg)`, opacity: 0 },
      ],
      { duration: BURST_MS, easing: EASE.out },
    ).onfinish = () => s.remove();
  }
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const boxOf = (el: Element | null | undefined): Box | null => {
  const r = el?.getBoundingClientRect();
  return r && r.width && r.height ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
};

/** `translate(x, y) scale(sx, sy)` that draws a `base`-sized box (origin top left) as `b`. */
const place = (base: Box, b: Box) => `translate(${b.x}px,${b.y}px) scale(${b.w / base.w},${b.h / base.h})`;

/**
 * The prototype's ghost: a copy of a thing lifts, then flies to where it went (Make component → the System tab, a
 * built draft → away into the code) and fades. With no `to` it drops away below. The ghost keeps the source's size and
 * scales to the target's (transform only, never width or height), along the in-out curve, then fades out.
 */
export function ghost(from: Element | Box | null, to: Element | Box | null = null, cls = "ip-ghost--comp", dur = DUR[4] + DUR[3]): Promise<void> {
  const f = from instanceof Element ? boxOf(from) : from;
  if (!f || !f.w || !f.h || reduced() || typeof document === "undefined") return Promise.resolve();
  const t0 = to instanceof Element ? boxOf(to) : to;
  const t = t0 ?? { x: f.x + f.w * 0.2, y: f.y + f.h + 60, w: f.w * 0.6, h: f.h * 0.6 };
  const g = document.createElement("div");
  g.className = `ip-ghost ${cls}`;
  g.setAttribute("aria-hidden", "true");
  g.style.width = `${f.w}px`;
  g.style.height = `${f.h}px`;
  g.style.transformOrigin = "0 0";
  document.body.appendChild(g);
  if (typeof g.animate !== "function") {
    g.remove();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    g.animate(
      [
        { transform: place(f, f), opacity: 1 },
        { transform: place(f, { x: f.x - 4, y: f.y - 10, w: f.w + 8, h: f.h + 8 }), opacity: 1, offset: 0.18 },
        { transform: place(f, t), opacity: t0 ? 0.9 : 0 },
      ],
      { duration: dur, easing: EASE.inOut },
    ).onfinish = () => {
      g.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: DUR[2], easing: EASE.out }).onfinish = () => g.remove();
      resolve();
    };
  });
}
