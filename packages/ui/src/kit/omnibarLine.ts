/**
 * The omnibar's line, for the kit ToastRegion (#221): a toast never covers the omnibar. The resting bar rises with the
 * home tool group as it wraps (OmnibarBar sets --ip-omnibar-lift inline on its own root, which a sibling can't read),
 * and in the home dock it is the dock's top. So the region measures where that line is, in its own .ip-home, and sets
 * `--ip-kit-toasts-line` (px from the bottom of the region's containing block up to the omnibar's top) on itself;
 * kit.css puts the region 8 px above it. Without a .ip-home or an omnibar the variable is unset and kit.css falls back
 * to the bar's resting line.
 *
 * It re-measures when the home, the omnibar or the tool group resize (ResizeObserver, as OmnibarBar does) and when the
 * lift changes (a MutationObserver on the bar's style, which runs before paint), and on `update()`, which ToastRegion
 * calls after each render. Layout offsets, not bounding boxes, so an arrive or rise animation's transform never
 * skews it. The function is self-contained (no imports, no module state): e2e/kit-toast-region.spec.ts runs this
 * exact code in Chromium against the built CSS.
 */
export interface OmnibarLine {
  /** Find the omnibar again (it may have mounted since) and place the region. */
  update(): void;
  /** Stop watching and drop the variable. */
  stop(): void;
}

export const OMNIBAR_LINE_VAR = "--ip-kit-toasts-line";

export function followOmnibarLine(region: HTMLElement): OmnibarLine {
  const name = "--ip-kit-toasts-line";
  const home = region.closest<HTMLElement>(".ip-home");
  let watched: Element[] = [];
  let ro: ResizeObserver | null = null;
  let mo: MutationObserver | null = null;

  /** The resting bar in this home, or the home dock it sits in (its top is the dock's top). */
  const find = (): { bar: HTMLElement; rest: HTMLElement; tools: HTMLElement | null } | null => {
    const rest = home?.querySelector<HTMLElement>(".ip-omnibar-rest");
    if (!home || !rest) return null;
    const dock = rest.closest<HTMLElement>(".ip-dock");
    return { bar: dock && home.contains(dock) ? dock : rest, rest, tools: home.querySelector<HTMLElement>(".ip-tools--home") };
  };

  /** `el`'s top border edge from `box`'s top padding edge, by layout offsets; null when `box` isn't an offset ancestor. */
  const topIn = (el: HTMLElement, box: Element): number | null => {
    let top = 0;
    let n: Element | null = el;
    while (n instanceof HTMLElement && n !== box) {
      top += n.offsetTop;
      n = n.offsetParent;
      if (n instanceof HTMLElement && n !== box) top += n.clientTop;
    }
    return n === box ? top : null;
  };

  const place = () => {
    const found = find();
    const box = region.offsetParent;
    if (!found || !box || !found.bar.offsetParent) {
      region.style.removeProperty(name);
      return;
    }
    let top = topIn(found.bar, box);
    if (top === null) {
      const b = box.getBoundingClientRect();
      top = found.bar.getBoundingClientRect().top - b.top - box.clientTop;
    }
    region.style.setProperty(name, `${Math.max(0, Math.round(box.clientHeight - top))}px`);
  };

  const watch = () => {
    const found = find();
    const next = [home, region.offsetParent, found?.bar, found?.rest, found?.tools].filter((e): e is Element => !!e);
    if (next.length === watched.length && next.every((e, i) => e === watched[i])) return;
    ro?.disconnect();
    mo?.disconnect();
    watched = next;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(place);
      for (const e of new Set(next)) ro.observe(e);
    }
    if (found && typeof MutationObserver !== "undefined") {
      mo = new MutationObserver(place);
      mo.observe(found.rest, { attributes: true, attributeFilter: ["style"] });
    }
  };

  const update = () => {
    if (!home) return;
    watch();
    place();
  };
  update();
  return {
    update,
    stop() {
      ro?.disconnect();
      mo?.disconnect();
      ro = mo = null;
      watched = [];
      region.style.removeProperty(name);
    },
  };
}
