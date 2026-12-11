/**
 * A Design-tab section that folds (master doc › V3-07 Inspector › Sections, MO-INS-7, keys): a 44 px header button
 * (aria-expanded, aria-controls; Space and Enter toggle it) with a chevron and, while folded, a summary of its values in
 * --muted on the right; then its body.
 *
 * Unfolding reveals the body with clip-path (inset(0 0 100% 0) → inset(0), never height) on the glide spring, its
 * rows fade up 4 px 24 ms apart, and the sections below FLIP down (liquid.morph). Folding clips the body shut, then the
 * sections below FLIP up and the summary fades in. A toggle mid-flight reverses from where it is, keeping its
 * velocity. The body keeps data-state (opening | open | closing | closed). Reduced motion: no clip, a 120 ms fade of
 * the body.
 */
import {
  dur,
  liquid,
  prefersReducedMotion,
  springAt,
  springs,
} from "@inspa/kit/motion";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { fitSummary, SUMMARY_SEP } from "./designModel.js";

type Rect = { left: number; top: number; width: number; height: number };

/** The clip of a body `p` open (0 shut, 1 open), from its top edge. */
const clipAt = (p: number) =>
  `inset(0px 0px ${Math.max(0, Math.round((1 - p) * 10000) / 100)}% 0px)`;

/** The sections after `el` in its column, and where each is now. */
function below(
  el: HTMLElement | null,
): Array<{ node: HTMLElement; rect: Rect }> {
  const out: Array<{ node: HTMLElement; rect: Rect }> = [];
  for (let n = el?.nextElementSibling; n; n = n.nextElementSibling) {
    if (!(n instanceof HTMLElement) || !n.offsetParent) continue;
    const r = n.getBoundingClientRect();
    out.push({
      node: n,
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    });
  }
  return out;
}

/** The spring state of one body: how open it is, how fast it moves, and its frame loop. */
interface Reveal {
  p: number;
  v: number;
  raf: number;
}

export interface FoldProps {
  section: string;
  title: ReactNode;
  /** What the header says while folded ("space-2 · space-0"). */
  summary: string;
  open: boolean;
  onToggle: () => void;
  /** More on the header's right, after the title (an action such as "4 sides"). */
  actions?: ReactNode;
  children: ReactNode;
}

export function Fold({
  section,
  title,
  summary,
  open,
  onToggle,
  actions,
  children,
}: FoldProps) {
  const id = useId();
  const reduced = prefersReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const reveal = useRef<Reveal>({ p: open ? 1 : 0, v: 0, raf: 0 });
  // The body stays laid out while it clips shut; it is hidden once shut.
  const [shown, setShown] = useState(open);
  const before = useRef<Array<{ node: HTMLElement; rect: Rect }>>([]);
  const toggled = useRef(false);
  const wasOpen = useRef(open);

  const toggle = () => {
    toggled.current = true;
    before.current = below(root.current);
    onToggle();
  };

  // FLIP the sections below from where they were (before the body appeared or went) into their place now.
  const flipBelow = () => {
    for (const { node, rect } of before.current) {
      if (!node.isConnected) continue;
      const now = node.getBoundingClientRect();
      if (Math.abs(now.top - rect.top) < 0.5) continue;
      void liquid.morph(
        node,
        { left: now.left, top: rect.top, width: now.width, height: now.height },
        { spring: "glide" },
      );
    }
    before.current = [];
  };

  useLayoutEffect(() => {
    const el = body.current;
    const r = reveal.current;
    const changed = wasOpen.current !== open;
    wasOpen.current = open;
    if (!toggled.current && !changed) {
      // First render, or a change from outside (a remembered fold): no motion.
      setShown(open);
      r.p = open ? 1 : 0;
      if (el) el.dataset.state = open ? "open" : "closed";
      return;
    }
    toggled.current = false;
    if (!el) return;
    cancelAnimationFrame(r.raf);
    if (reduced) {
      el.style.clipPath = "";
      if (open) {
        setShown(true);
        el.dataset.state = "opening";
        void liquid
          .enter(el, { reduce: true })
          .then(() => (el.dataset.state = open ? "open" : el.dataset.state!));
      } else {
        setShown(false);
        el.dataset.state = "closed";
      }
      r.p = open ? 1 : 0;
      return;
    }
    if (open) {
      setShown(true);
      el.hidden = false;
      flipBelow();
    }
    el.dataset.state = open ? "opening" : "closing";
    el.dataset.motion = "glide";
    const target = open ? 1 : 0;
    const { stiffness: k, damping: c } = springs.glide;
    // Rows fade up 4 px, 40 ms after the shape, 24 ms apart (V3-01 M5), only on the way in.
    const rows =
      open && r.p < 0.05
        ? [
            ...el.querySelectorAll<HTMLElement>(
              ":scope > * > *, :scope > *:not(:has(> *))",
            ),
          ].slice(0, 12)
        : [];
    const t0 = performance.now();
    let last = t0;
    const tick = (now: number) => {
      const dt = Math.min(0.064, (now - last) / 1000);
      last = now;
      // Semi-implicit Euler on the glide spring (mass 1), in 2 ms slices: the velocity carries over a reversal.
      for (let s = dt; s > 0; s -= 0.002) {
        const h = Math.min(0.002, s);
        r.v += (-k * (r.p - target) - c * r.v) * h;
        r.p += r.v * h;
      }
      el.style.clipPath = clipAt(Math.min(1, Math.max(0, r.p)));
      rows.forEach((row, i) => {
        const after = now - t0 - 40 - 24 * Math.min(i, 5);
        const q = after <= 0 ? 0 : Math.min(1, springAt(springs.glide, after));
        row.style.opacity = String(q);
        row.style.transform =
          q >= 1 ? "" : `translate(0px, ${(4 * (1 - q)).toFixed(2)}px)`;
      });
      const rest = Math.abs(r.p - target) < 0.002 && Math.abs(r.v) < 0.01;
      const rowsDone = !rows.length || now - t0 > 40 + 24 * 5 + dur.glide;
      if (!rest || !rowsDone) {
        r.raf = requestAnimationFrame(tick);
        return;
      }
      r.p = target;
      r.v = 0;
      el.style.clipPath = "";
      for (const row of rows) {
        row.style.opacity = "";
        row.style.transform = "";
      }
      if (open) el.dataset.state = "open";
      else {
        before.current = below(root.current);
        el.dataset.state = "closed";
        setShown(false);
      }
    };
    el.style.clipPath = clipAt(r.p);
    r.raf = requestAnimationFrame(tick);
  }, [open, reduced]);

  // Shut: once the body is hidden, the sections below come up into the room it left.
  useLayoutEffect(() => {
    if (!shown && before.current.length) flipBelow();
  }, [shown]);

  useLayoutEffect(() => () => cancelAnimationFrame(reveal.current.raf), []);

  return (
    <div
      ref={root}
      className="v-sec ed-fold"
      data-testid={`editor-design-${section}`}
      data-open={open ? "" : undefined}
    >
      <div className="ed-fold-h">
        <button
          type="button"
          className="ed-fold-head"
          aria-expanded={open}
          aria-controls={id}
          data-testid={`editor-design-${section}-head`}
          onClick={toggle}
          onKeyDown={(e) => {
            // Space and Enter fold or unfold (a button does both natively; the canvas's Enter walk must not see this one).
            if (e.key !== "Enter") return;
            e.preventDefault();
            e.stopPropagation();
            toggle();
          }}
        >
          <svg
            className="ch"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 4l4 4-4 4" />
          </svg>
          <span className="t">{title}</span>
          {!open && summary && <FoldSummary key={summary} text={summary} />}
        </button>
        {open && actions}
      </div>
      <div
        ref={body}
        id={id}
        className="ed-fold-body"
        data-fold-body=""
        hidden={!shown}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * A folded header's summary that never clips a token (AU-6, #1255): when the whole text doesn't fit the header, it
 * drops whole tokens from the end and says "+n" for them, measured in the header itself (so it holds at 280 and
 * 296 px and with any title). The full text stays in the title tooltip.
 */
function FoldSummary({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const tokens = text.split(SUMMARY_SEP);
  const [keep, setKeep] = useState(tokens.length);
  // Re-fit from the whole text when the sheet's width changes.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.parentElement?.clientWidth ?? 0;
    const ro = new ResizeObserver(() => {
      const now = el.parentElement?.clientWidth ?? 0;
      if (now !== w) {
        w = now;
        setKeep(tokens.length);
      }
    });
    if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [tokens.length]);
  // Drop one token at a time until it fits (a summary holds at most three, so this settles within a few layouts).
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && keep > 0 && el.scrollWidth > el.clientWidth + 0.5)
      setKeep(keep - 1);
  }, [keep, text]);
  const shown = fitSummary(tokens, keep);
  return (
    <span
      ref={ref}
      className="sum"
      title={shown === text ? undefined : text}
      data-testid="editor-fold-summary"
      data-fit={shown === text ? "whole" : "dropped"}
    >
      {shown}
    </span>
  );
}
