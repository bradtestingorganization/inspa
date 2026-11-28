/**
 * Motion helpers (Ink v8, change list J) that CSS alone can't do: the prototype's sparkle burst when a handoff lands.
 * Nothing moves when the viewer asked for reduced motion.
 */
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
      { duration: 900 + Math.random() * 300, easing: "cubic-bezier(.2,.8,.2,1)" },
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

/**
 * The prototype's ghost: a copy of a thing lifts, then flies to where it went (Make component → the System tab, a
 * built draft → away into the code) and fades. With no `to` it drops away below.
 */
export function ghost(from: Element | Box | null, to: Element | Box | null = null, cls = "ip-ghost--comp", dur = 560): Promise<void> {
  const f = from instanceof Element ? boxOf(from) : from;
  if (!f || reduced() || typeof document === "undefined") return Promise.resolve();
  const t0 = to instanceof Element ? boxOf(to) : to;
  const t = t0 ?? { x: f.x + f.w * 0.2, y: f.y + f.h + 60, w: f.w * 0.6, h: f.h * 0.6 };
  const g = document.createElement("div");
  g.className = `ip-ghost ${cls}`;
  g.setAttribute("aria-hidden", "true");
  document.body.appendChild(g);
  if (typeof g.animate !== "function") {
    g.remove();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    g.animate(
      [
        { transform: `translate(${f.x}px,${f.y}px)`, width: `${f.w}px`, height: `${f.h}px`, opacity: 1 },
        { transform: `translate(${f.x - 4}px,${f.y - 10}px)`, width: `${f.w + 8}px`, height: `${f.h + 8}px`, opacity: 1, offset: 0.18 },
        { transform: `translate(${t.x}px,${t.y}px)`, width: `${t.w}px`, height: `${t.h}px`, opacity: t0 ? 0.9 : 0 },
      ],
      { duration: dur, easing: "cubic-bezier(.5,0,.2,1)" },
    ).onfinish = () => {
      g.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 180 }).onfinish = () => g.remove();
      resolve();
    };
  });
}
