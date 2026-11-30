/**
 * Pinned states inside the app's frame (#440; master doc › Canvas screens › E04 Frames › FR-10 Pinned state): records
 * the clicks and keys since the page loaded, answers `inspa:capture-state` with a recipe (the route the steps start on,
 * the fixture state the frame shows, the steps), and `inspa:restore-state` by replaying one once the app has drawn.
 *
 * - **Recording.** Bubble-phase listeners, so a click the overlay swallowed (a selection) is not a step, nor is a click
 *   on the overlay's own chrome, nor the ⌘⇧S that asks for the capture. Typed characters are not steps (a recipe is
 *   clicks and keys like Enter and Escape). A step taken on another route than the last one starts the recipe over
 *   from that route: replay always starts where the steps start, and the `MAX_PIN_STEPS` budget is spent on the state.
 * - **State.** The frame's fixture state is the `__inspa_state` parameter on its URL (`FRAME_STATE_PARAM`, the one the
 *   proxy answers from); the recipe's route leaves it out. A restore never reloads to change state: the editor opens
 *   the pinned frame on its base state's URL, and a reload here could loop.
 * - **Replay.** `inspa:ready` arrives before a React app draws, so the replay first waits for the page to draw
 *   anything (else `timeout`), then for each step's element (else `unreachable` with that step's index). A recipe that
 *   is not one answers `invalid`. After a replay the recipe's steps count as recorded, so a deeper state can be pinned.
 * - **Origins.** A capture carries page text (the dialog's title) and the URL, so it answers only the http(s) origin that
 *   asked, like `inspa:boxes` (./draw.ts).
 */
import { FRAME_STATE_PARAM } from "@inspa/protocol/overlay/constants";
import { OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { cssPath } from "../element.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";

type Target = { selector: string; src: string | null; text?: string };
type Mods = { alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean };
type Step = { action: "click"; target: Target } | { action: "key"; key: string; mods?: Mods; target: Target | null };
type Recipe = { route: string; state: string | null; steps: Step[] };

/** `MAX_PIN_STEPS` in `@inspa/protocol` (frame-states); the overlay carries no zod, and a test keeps the two equal. */
export const RECIPE_MAX_STEPS = 8;
/** `MAX_RECIPE_BYTES` in `@inspa/protocol` (overlay/state-recipe), in UTF-8 bytes of the recipe's JSON. */
export const RECIPE_MAX_BYTES = 16 * 1024;
/** How long the page gets to draw, and then each step's element to appear, before a restore gives up. */
export const STEP_WAIT_MS = 4000;
const POLL_MS = 50;
/** Lets the app react to one replayed step (open the dialog) before the next. */
const SETTLE_MS = 30;
/** The protocol's caps on a target. */
const MAX_SELECTOR = 512;
const MAX_TEXT = 120;
/** A frame state id (`FrameStateIdSchema`). */
const STATE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** What a click is about: the control, not the icon inside it. */
const CONTROL = "button, a, [role=button], [role=tab], [role=menuitem], [role=option], input, select, label, summary, [data-testid]";
const MOD_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
/** Body children that are not the app's drawing (an empty `#root` is not drawn either). */
const NOT_DRAWN = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "LINK"]);

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const textOf = (el: Element) => (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_TEXT);
const isHttpOrigin = (o: unknown): o is string => typeof o === "string" && /^https?:\/\/[^/]+$/.test(o);

/** A recipe-shaped value: just enough to replay it safely; the editor validated it with the protocol's schema. */
function asRecipe(v: unknown): Recipe | null {
  const r = v as Partial<Recipe> | null;
  if (!r || typeof r !== "object" || typeof r.route !== "string" || !r.route.startsWith("/") || r.route.startsWith("//")) return null;
  if (!Array.isArray(r.steps) || r.steps.length > RECIPE_MAX_STEPS) return null;
  const okTarget = (t: unknown) => !!t && typeof (t as Target).selector === "string" && (t as Target).selector.length > 0;
  for (const s of r.steps as unknown[]) {
    const step = s as Partial<Step> | null;
    if (!step || typeof step !== "object") return null;
    if (step.action === "click" && okTarget(step.target)) continue;
    if (step.action === "key" && typeof step.key === "string" && step.key && (step.target === null || okTarget(step.target))) continue;
    return null;
  }
  return { route: r.route, state: typeof r.state === "string" ? r.state : null, steps: r.steps as Step[] };
}

export function installStateRecipe(ctx: OverlayContext): OverlayFeature {
  const { doc, win } = ctx;
  /** The steps since load (one more than a recipe keeps, so capture can say there were too many). */
  let steps: Step[] = [];
  /** The route the recorded steps start on. */
  let start: string;
  let replaying = false;
  let gone = false;

  /** The page's route without the state parameter: path, query and hash. */
  const routeNow = () => {
    const query = new URLSearchParams(win.location.search);
    query.delete(FRAME_STATE_PARAM);
    const q = query.toString();
    return `${win.location.pathname}${q ? `?${q}` : ""}${win.location.hash}`;
  };
  /** The fixture state this frame shows, or null for the app's live data. */
  const stateNow = () => {
    const id = new URLSearchParams(win.location.search).get(FRAME_STATE_PARAM);
    return id && STATE_ID.test(id) ? id : null;
  };
  start = routeNow();

  const quote = (s: string) => JSON.stringify(s).slice(1, -1);
  const targetOf = (el: Element): Target => {
    const tid = el.getAttribute("data-testid");
    const id = el.getAttribute("id");
    let selector = tid ? `[data-testid="${quote(tid)}"]` : id && /^[A-Za-z][\w-]*$/.test(id) ? `#${id}` : cssPath(el, 8) || el.tagName.toLowerCase();
    if (selector.length > MAX_SELECTOR) selector = cssPath(el, 3) || el.tagName.toLowerCase();
    const text = textOf(el);
    return { selector, src: el.getAttribute(SRC_ATTRIBUTE), ...(text ? { text } : {}) };
  };
  /** The step's element: by its selector, the one with the recorded text first, then the recorded source location. */
  const find = (t: Target): Element | null => {
    let list: Element[];
    try {
      list = Array.from(doc.querySelectorAll(t.selector));
    } catch {
      return null;
    }
    if (list.length > 1 && t.text) list = list.filter((e) => textOf(e) === t.text).concat(list);
    if (list.length > 1 && t.src) list = list.filter((e) => e.getAttribute(SRC_ATTRIBUTE) === t.src).concat(list);
    return list[0] ?? null;
  };
  const ours = (el: Element | null) => !!el?.closest?.(`[${OVERLAY_ATTRIBUTE}]`) || (!!el && ctx.layer.contains(el));
  const push = (s: Step) => {
    if (replaying) return;
    const here = routeNow();
    if (here !== start) {
      // The steps so far led here; the state starts on this route.
      start = here;
      steps = [];
    }
    if (steps.length <= RECIPE_MAX_STEPS) steps.push(s);
  };

  const onClick = (e: MouseEvent) => {
    const t = e.target as Element | null;
    if (!t || typeof t.closest !== "function" || ours(t)) return;
    push({ action: "click", target: targetOf(t.closest(CONTROL) ?? t) });
  };
  const onKey = (e: KeyboardEvent) => {
    if (!e.key || MOD_KEYS.has(e.key) || e.isComposing) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return; // typed text is not a step
    if (e.key.toLowerCase() === "s" && e.shiftKey && (e.metaKey || e.ctrlKey)) return; // ⌘⇧S: pin this state
    const mods: Mods = {};
    if (e.altKey) mods.alt = true;
    if (e.ctrlKey) mods.ctrl = true;
    if (e.metaKey) mods.meta = true;
    if (e.shiftKey) mods.shift = true;
    const el = doc.activeElement && doc.activeElement !== doc.body && doc.activeElement !== doc.documentElement ? doc.activeElement : null;
    if (ours(el)) return;
    push({ action: "key", key: e.key.slice(0, 32), ...(Object.keys(mods).length ? { mods } : {}), target: el ? targetOf(el) : null });
  };
  doc.addEventListener("click", onClick);
  doc.addEventListener("keydown", onKey);

  /** The open dialog's title, for the name the editor offers. */
  const title = () => {
    const d = doc.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
    if (!d) return "";
    const h = d.querySelector("h1, h2, h3, [role=heading]");
    return (h?.textContent || d.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, MAX_TEXT);
  };

  const capture = (id: string, origin: string) => {
    const base = { type: "inspa:state-captured" as const, version: PROTOCOL_VERSION, id };
    if (routeNow() !== start) {
      // The page moved since the last step (a link the app followed itself): the state is this route.
      start = routeNow();
      steps = [];
    }
    if (steps.length > RECIPE_MAX_STEPS)
      return ctx.post({ ...base, ok: false, reason: "Too many steps since the page loaded to pin: reload the screen and open the state again." }, origin);
    const recipe: Recipe = { route: start, state: stateNow(), steps: steps.slice() };
    if (start.length > 2048 || bytes(recipe) > RECIPE_MAX_BYTES) return ctx.post({ ...base, ok: false, reason: "This state is too big to keep." }, origin);
    const t = title();
    ctx.post({ ...base, ok: true, recipe, ...(t ? { title: t } : {}), url: String(win.location.href) }, origin);
  };

  /** Resolves with what `get` finds, or null once `STEP_WAIT_MS` has passed (or the overlay is gone). */
  const waitFor = <T>(get: () => T | null) =>
    new Promise<T | null>((resolve) => {
      const until = Date.now() + STEP_WAIT_MS;
      const tick = () => {
        const found = gone ? null : get();
        if (found || gone || Date.now() > until) return resolve(found);
        setTimeout(tick, POLL_MS);
      };
      tick();
    });
  /** True once the app has drawn something of its own. */
  const drawn = () =>
    Array.from(doc.body?.children ?? []).some((el) => !ours(el) && !NOT_DRAWN.has(el.tagName) && (el.childElementCount > 0 || !!textOf(el))) || null;

  const restore = async (id: string, raw: unknown) => {
    const out = { type: "inspa:state-restored" as const, version: PROTOCOL_VERSION, id };
    const recipe = asRecipe(raw);
    if (!recipe) return ctx.post({ ...out, ok: false, reason: "invalid" });
    replaying = true;
    try {
      if (recipe.route !== routeNow()) {
        const url = new URL(recipe.route, win.location.href);
        const state = stateNow();
        if (state) url.searchParams.set(FRAME_STATE_PARAM, state);
        win.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
        // Client routers re-render on popstate; pushState alone doesn't fire it (as ./routes.ts).
        const Pop = (win as unknown as { PopStateEvent?: typeof PopStateEvent }).PopStateEvent;
        win.dispatchEvent(Pop ? new Pop("popstate", { state: null }) : new Event("popstate"));
      }
      if (!(await waitFor(drawn))) return ctx.post({ ...out, ok: false, reason: "timeout" });
      for (let i = 0; i < recipe.steps.length; i++) {
        const s = recipe.steps[i]!;
        const el = s.target ? await waitFor(() => find(s.target!)) : (doc.activeElement ?? doc.body);
        if (gone) return;
        if (!el) return ctx.post({ ...out, ok: false, reason: "unreachable", step: i });
        if (s.action === "click") {
          if (typeof (el as HTMLElement).click === "function") (el as HTMLElement).click();
          else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        } else {
          const init = {
            key: s.key,
            bubbles: true,
            cancelable: true,
            altKey: !!s.mods?.alt,
            ctrlKey: !!s.mods?.ctrl,
            metaKey: !!s.mods?.meta,
            shiftKey: !!s.mods?.shift,
          };
          if (s.target) (el as HTMLElement).focus?.();
          el.dispatchEvent(new KeyboardEvent("keydown", init));
          el.dispatchEvent(new KeyboardEvent("keyup", init));
        }
        await new Promise((r) => setTimeout(r, SETTLE_MS));
      }
      // The state is open again: its steps are the ones recorded so far, so ⌘⇧S from here pins a deeper one.
      start = recipe.route;
      steps = recipe.steps.slice();
      ctx.post({ ...out, ok: true });
    } catch {
      ctx.post({ ...out, ok: false, reason: "invalid" });
    } finally {
      replaying = false;
    }
  };

  return {
    onMessage: {
      "inspa:capture-state": (data, e) => {
        if (isHttpOrigin(e.origin)) capture(data.id, e.origin);
      },
      "inspa:restore-state": (data) => void restore(data.id, data.recipe),
    },
    dispose: () => {
      gone = true;
      doc.removeEventListener("click", onClick);
      doc.removeEventListener("keydown", onKey);
    },
  };
}
