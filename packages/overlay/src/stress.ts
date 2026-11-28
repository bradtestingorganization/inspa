/**
 * Stress test (#428), overlay side: stress the live page the way real content
 * and real users do (long translations, RTL, 200% text, empty strings, long
 * unbroken words) and list the elements that break under it.
 *
 * Preview only: text nodes' `data`, `dir` on `<html>` and an inline
 * `font-size` on `<html>` are changed in the DOM, never in source, and each is
 * remembered so switching a mode off puts back exactly what was there. When the
 * app re-renders (hot reload, a route change, data arriving) the modes are
 * applied again to the new nodes; a text node the app itself changed meanwhile
 * keeps the app's new text as its original.
 *
 * The pure parts (pseudo-localiser, long words, broken-element detection) are
 * exported for tests; `installStress` wires them to a window and answers
 * `inspa:stress` / `inspa:stress-select`.
 */
import type { MessageHandlers } from "./features.js";
import {
  MAX_STRESS_BROKEN,
  PROTOCOL_VERSION,
  STRESS_TEXT_MODES,
  type StressBroken,
  type StressMode,
  type StressReason,
  type StressResultMessage,
  parseStressModes,
} from "./protocol.js";

const OVERLAY_SELECTOR = "[data-inspa-overlay]";
const SRC = "data-inspa-src";
const COMPONENT = "data-inspa-component";
const USAGE = "data-inspa-usage";
/** Text in these is never stressed (not visible text, or a form value). */
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "TITLE", "OPTION"]);
/** Quiet period after the app's DOM changes before stressing the new nodes and re-checking. */
export const STRESS_SETTLE_MS = 120;
/** At most this many siblings are compared for overlaps (per parent). */
const MAX_SIBLINGS = 60;
/** Pixels of slack before something counts as overflowing / overlapping (sub-pixel rounding). */
const SLACK = 1;

const ACCENTS: Record<string, string> = {
  a: "á", c: "ç", e: "é", i: "í", n: "ñ", o: "ó", u: "ú", s: "š", y: "ý", z: "ž",
  A: "Å", C: "Ç", E: "É", I: "Ï", N: "Ñ", O: "Ö", U: "Ü", S: "Š", Y: "Ý", Z: "Ž",
};

/** A 40-character word with no break opportunity (a long German compound, cut to length). */
export const LONG_WORD = "Rechtsschutzversicherungsgesellschaften".padEnd(40, "s");

/** Split into leading whitespace, the text, trailing whitespace. */
function trimParts(text: string): [string, string, string] {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  return [m[1] ?? "", m[2] ?? "", m[3] ?? ""];
}

/**
 * Pseudo-localise: accented letters, about 40% longer, bracketed so cut-off text
 * is obvious (`Invoices` → `[Ïñvóíçéš ····]`). Whitespace around it is kept.
 */
export function pseudoLocalize(text: string): string {
  const [lead, core, trail] = trimParts(text);
  if (!core) return text;
  const accented = Array.from(core, (ch) => ACCENTS[ch] ?? ch).join("");
  const pad = "·".repeat(Math.max(1, Math.ceil(core.length * 0.4)));
  return `${lead}[${accented} ${pad}]${trail}`;
}

/** Append one unbroken 40-character word. */
export function withLongWord(text: string): string {
  const [lead, core, trail] = trimParts(text);
  if (!core) return text;
  return `${lead}${core} ${LONG_WORD}${trail}`;
}

/** The stressed form of `original` under `modes` (Empty text wins; Long text then Long words). */
export function stressText(original: string, modes: readonly StressMode[]): string {
  if (modes.includes("empty-text")) return "";
  let out = original;
  if (modes.includes("long-text")) out = pseudoLocalize(out);
  if (modes.includes("long-words")) out = withLongWord(out);
  return out;
}

/** True when any of `modes` changes the page's text. */
export function textStressed(modes: readonly StressMode[]): boolean {
  return modes.some((m) => STRESS_TEXT_MODES.includes(m));
}

/** Visible text nodes of `root` with non-whitespace text (outside the overlay, scripts, styles, form values). */
export function visibleTextNodes(root: Node): Text[] {
  const doc = root.ownerDocument ?? (root as Document);
  const out: Text[] = [];
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (!t.data.trim()) continue;
    const parent = t.parentElement;
    if (!parent || SKIP_TAGS.has(parent.tagName) || parent.closest(OVERLAY_SELECTOR)) continue;
    out.push(t);
  }
  return out;
}

/**
 * Remembers the original text of every node it stresses and puts it back.
 * A node whose text the app changed since (it no longer holds what was written)
 * takes the app's text as its new original.
 */
export class TextStresser {
  private nodes = new Map<Text, { original: string; applied: string }>();

  get size(): number {
    return this.nodes.size;
  }

  /** Stress every visible text node under `root` (and the ones stressed before) for `modes`; none → restore. */
  apply(root: Node, modes: readonly StressMode[]): void {
    if (!textStressed(modes)) {
      this.restore();
      return;
    }
    for (const [node, entry] of this.nodes) {
      if (!node.isConnected) {
        this.nodes.delete(node);
        continue;
      }
      if (node.data !== entry.applied) entry.original = node.data;
    }
    for (const node of visibleTextNodes(root)) {
      if (!this.nodes.has(node)) this.nodes.set(node, { original: node.data, applied: node.data });
    }
    for (const [node, entry] of this.nodes) {
      const next = stressText(entry.original, modes);
      if (node.data !== next) node.data = next;
      entry.applied = next;
    }
  }

  /** Put every stressed node's text back (unless the app changed it meanwhile). */
  restore(): void {
    for (const [node, entry] of this.nodes) {
      if (node.isConnected && node.data === entry.applied && node.data !== entry.original) node.data = entry.original;
    }
    this.nodes.clear();
  }
}

/** `dir="rtl"` and the doubled root font size on `<html>`, with what was there before. */
export class RootStresser {
  private dir: { value: string | null } | null = null;
  private font: { value: string; priority: string } | null = null;

  apply(root: HTMLElement, win: Window, modes: readonly StressMode[]): void {
    if (modes.includes("rtl")) {
      if (!this.dir) this.dir = { value: root.getAttribute("dir") };
      if (root.getAttribute("dir") !== "rtl") root.setAttribute("dir", "rtl");
    } else this.restoreDir(root);
    if (modes.includes("text-200")) {
      if (!this.font) {
        this.font = { value: root.style.getPropertyValue("font-size"), priority: root.style.getPropertyPriority("font-size") };
        let px = 16;
        try {
          px = parseFloat(win.getComputedStyle(root).fontSize) || 16;
        } catch {
          // no computed style: browser default
        }
        root.style.setProperty("font-size", `${px * 2}px`, "important");
      }
    } else this.restoreFont(root);
  }

  restore(root: HTMLElement): void {
    this.restoreDir(root);
    this.restoreFont(root);
  }

  private restoreDir(root: HTMLElement) {
    if (!this.dir) return;
    if (this.dir.value === null) root.removeAttribute("dir");
    else root.setAttribute("dir", this.dir.value);
    this.dir = null;
  }

  private restoreFont(root: HTMLElement) {
    if (!this.font) return;
    if (this.font.value) root.style.setProperty("font-size", this.font.value, this.font.priority);
    else root.style.removeProperty("font-size");
    if (!root.getAttribute("style")) root.removeAttribute("style");
    this.font = null;
  }
}

/** One broken element (before it gets an id). */
export interface BrokenElement {
  el: Element;
  reason: StressReason;
  detail: string;
}

function hasOwnText(el: Element): boolean {
  for (const n of Array.from(el.childNodes)) if (n.nodeType === 3 && (n.textContent ?? "").trim()) return true;
  return false;
}

function labelOf(el: Element): string {
  const c = el.getAttribute(COMPONENT);
  return c ? `<${c}>` : `<${el.tagName.toLowerCase()}>`;
}

const outOfFlow = (cs: CSSStyleDeclaration) => cs.position === "absolute" || cs.position === "fixed";

/**
 * The stamped elements that are broken right now: content clipped by their own
 * `overflow` (not visible) or spilling out of their box, text that runs past
 * the parent, and elements overlapping a sibling. One entry per element (the
 * first reason found), document order, at most `max`.
 */
export function findBroken(doc: Document, win: Window, max = MAX_STRESS_BROKEN): { broken: BrokenElement[]; truncated: boolean } {
  const broken: BrokenElement[] = [];
  const seen = new Set<Element>();
  const els = Array.from(doc.querySelectorAll(`[${SRC}]`)).filter((el) => !el.closest(OVERLAY_SELECTOR));
  const style = new Map<Element, CSSStyleDeclaration>();
  const cs = (el: Element) => {
    let s = style.get(el);
    if (!s) {
      s = win.getComputedStyle(el);
      style.set(el, s);
    }
    return s;
  };
  const visible = (el: Element) => {
    const s = cs(el);
    if (s.display === "none" || s.visibility === "hidden" || s.visibility === "collapse") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  const add = (el: Element, reason: StressReason, detail: string) => {
    if (seen.has(el)) return;
    seen.add(el);
    broken.push({ el, reason, detail });
  };

  for (const el of els) {
    if (broken.length > max) break;
    if (!visible(el)) continue;
    const s = cs(el);
    const { scrollWidth: sw, clientWidth: cw, scrollHeight: sh, clientHeight: ch } = el;
    const overX = cw > 0 && sw > cw + SLACK ? sw - cw : 0;
    const overY = ch > 0 && sh > ch + SLACK ? sh - ch : 0;
    const ox = s.overflowX || s.overflow || "visible";
    const oy = s.overflowY || s.overflow || "visible";
    if (overX && ox !== "visible") {
      add(el, "clipped", `content clipped by ${Math.round(overX)}px (overflow: ${ox})`);
      continue;
    }
    if (overY && oy !== "visible") {
      add(el, "clipped", `content clipped by ${Math.round(overY)}px vertically (overflow: ${oy})`);
      continue;
    }
    if (overX) {
      add(el, "overflow", `content overflows its box by ${Math.round(overX)}px`);
      continue;
    }
    if (overY) {
      add(el, "overflow", `content overflows its box by ${Math.round(overY)}px vertically`);
      continue;
    }
    const parent = el.parentElement;
    if (parent && hasOwnText(el) && !outOfFlow(s)) {
      const r = el.getBoundingClientRect();
      const p = parent.getBoundingClientRect();
      if (p.width > 0) {
        const past = Math.max(r.right - p.right, p.left - r.left);
        if (past > SLACK) {
          add(el, "spill", `text spills past its parent by ${Math.round(past)}px`);
          continue;
        }
      }
    }
  }

  // Overlaps: siblings in normal flow whose boxes intersect (the later one is listed).
  const parents = new Set<Element>();
  for (const el of els) if (el.parentElement) parents.add(el.parentElement);
  for (const parent of parents) {
    if (broken.length > max) break;
    const kids = Array.from(parent.children)
      .filter((k) => k.hasAttribute(SRC) && !k.closest(OVERLAY_SELECTOR))
      .slice(0, MAX_SIBLINGS)
      .filter((k) => visible(k) && !outOfFlow(cs(k)));
    if (kids.length < 2) continue;
    const rects = kids.map((k) => k.getBoundingClientRect());
    for (let i = 1; i < kids.length; i++) {
      if (seen.has(kids[i]!)) continue;
      for (let j = 0; j < i; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > SLACK && h > SLACK) {
          add(kids[i]!, "overlap", `overlaps ${labelOf(kids[j]!)} by ${Math.round(w)}×${Math.round(h)}px`);
          break;
        }
      }
    }
  }

  const truncated = broken.length > max;
  // Document order (overlaps were found after the per-element checks).
  const order = new Map(els.map((el, i) => [el, i] as const));
  broken.sort((a, b) => (order.get(a.el) ?? 0) - (order.get(b.el) ?? 0));
  return { broken: broken.slice(0, max), truncated };
}

export interface StressOptions {
  win: Window;
  doc?: Document;
  /** Post to the UI (the overlay's `post`). */
  post: (msg: StressResultMessage) => void;
  /** Select an element in the overlay (scrolls it into view, posts `inspa:select`). */
  select: (el: Element) => void;
  /** Drop an in-place text edit without applying it: pseudo-text must never be committed. */
  cancelText: () => void;
}

export interface StressHandle {
  /** `inspa:stress`, `inspa:stress-select`. */
  readonly onMessage: MessageHandlers;
  readonly modes: StressMode[];
  /** A mode that changes the page's text is on: inline text editing must not start. */
  readonly textLocked: boolean;
  /** Apply `modes` (empty: restore everything) and report. */
  set(modes: readonly StressMode[]): void;
  /** Select the broken element with this id from the last report. */
  select(id: number): void;
  destroy(): void;
}

/** Wire the stress modes to a page: apply, re-apply after the app re-renders, report broken elements. */
export function installStress(options: StressOptions): StressHandle {
  const { win, post } = options;
  const doc = options.doc ?? win.document;
  const text = new TextStresser();
  const root = new RootStresser();
  let modes: StressMode[] = [];
  let ids = new Map<number, Element>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reportTimer: ReturnType<typeof setTimeout> | undefined;

  const MO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  const observer =
    typeof MO === "function"
      ? new MO((records: MutationRecord[]) => {
          const app = records.some((r) => {
            const t = (r.target.nodeType === 1 ? r.target : r.target.parentNode) as Element | null;
            return !t?.closest?.(OVERLAY_SELECTOR);
          });
          if (app) schedule();
        })
      : null;

  const html = () => doc.documentElement as HTMLElement | null;

  function applyNow() {
    const body = doc.body;
    if (body) text.apply(body, modes);
    const r = html();
    if (r) {
      if (modes.length) root.apply(r, win, modes);
      else root.restore(r);
    }
    observer?.takeRecords(); // our own writes are not app changes
  }

  function watch() {
    observer?.disconnect();
    if (!observer || !modes.length) return;
    observer.observe(doc.documentElement ?? doc, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["dir"] });
  }

  function report() {
    if (reportTimer !== undefined) clearTimeout(reportTimer);
    reportTimer = undefined;
    ids = new Map();
    let broken: StressBroken[] = [];
    let truncated = false;
    if (modes.length) {
      const found = findBroken(doc, win);
      truncated = found.truncated;
      broken = found.broken.map((b, i) => {
        ids.set(i + 1, b.el);
        const usage = b.el.getAttribute(USAGE);
        return {
          id: i + 1,
          src: b.el.getAttribute(SRC) ?? "",
          ...(usage ? { usage } : {}),
          component: b.el.getAttribute(COMPONENT) ?? "",
          tag: b.el.tagName.toLowerCase(),
          reason: b.reason,
          detail: b.detail,
        };
      });
    }
    post({ type: "inspa:stress-result", version: PROTOCOL_VERSION, modes: [...modes], broken, ...(truncated ? { truncated: true } : {}) });
  }

  /** Report once layout has settled (fonts, images, the frame's next paint). */
  function reportSoon() {
    if (reportTimer !== undefined) clearTimeout(reportTimer);
    reportTimer = setTimeout(report, 60);
  }

  function schedule() {
    if (!modes.length) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      applyNow();
      reportSoon();
    }, STRESS_SETTLE_MS);
  }

  const onResize = () => {
    if (modes.length) reportSoon();
  };
  win.addEventListener("resize", onResize);

  function set(next: readonly StressMode[]) {
    modes = [...next];
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    applyNow();
    watch();
    if (modes.length) reportSoon();
    else report();
  }

  function select(id: number) {
    const el = ids.get(id);
    if (el && el.isConnected) options.select(el);
  }

  return {
    onMessage: {
      "inspa:stress": (data) => {
        const modes = parseStressModes(data.modes);
        if (modes.some((m) => STRESS_TEXT_MODES.includes(m))) options.cancelText(); // pseudo-text must never be committed
        set(modes);
      },
      "inspa:stress-select": (data) => {
        if (typeof data.id === "number") select(data.id);
      },
    },
    get modes() {
      return [...modes];
    },
    get textLocked() {
      return textStressed(modes);
    },
    set,
    select,
    destroy() {
      observer?.disconnect();
      win.removeEventListener("resize", onResize);
      if (timer !== undefined) clearTimeout(timer);
      if (reportTimer !== undefined) clearTimeout(reportTimer);
      modes = [];
      text.restore();
      const r = html();
      if (r) root.restore(r);
    },
  };
}
