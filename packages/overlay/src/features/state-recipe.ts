/**
 * Pinned states inside the app's frame (#440, FR-10): records the clicks and keys since the page loaded, answers
 * `inspa:capture-state` with a recipe (route + steps), and `inspa:restore-state` by replaying one once the app has drawn.
 * A step whose element never shows answers `ok: false, reason: "unreachable"` with the step's index.
 * Listens in the bubble phase, so a click the overlay swallowed (a selection) is not a step; replayed events are not recorded.
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { cssPath } from "../element.js";
import { PROTOCOL_VERSION } from "../protocol.js";

type Target = { selector: string; src: string | null; text?: string };
type Step = { action: "click"; target: Target } | { action: "key"; key: string; mods?: Record<string, boolean>; target: Target | null };

const MAX_STEPS = 8; // MAX_PIN_STEPS
const MAX_BYTES = 16 * 1024;
/** How long each step's element gets to appear after the app's first paint. */
const STEP_WAIT_MS = 4000;
const POLL_MS = 50;

export function installStateRecipe(ctx: OverlayContext): OverlayFeature {
  const { doc, win } = ctx;
  const steps: Step[] = [];
  let replaying = false;
  let gone = false;

  const q = (s: string) => JSON.stringify(s).slice(1, -1);
  const targetOf = (el: Element): Target => {
    const tid = el.getAttribute("data-testid");
    const id = el.getAttribute("id");
    const selector = tid ? `[data-testid="${q(tid)}"]` : id && /^[A-Za-z][\w-]*$/.test(id) ? `#${id}` : cssPath(el, 8) || el.tagName.toLowerCase();
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
    return { selector, src: el.getAttribute("data-inspa-src"), ...(text ? { text } : {}) };
  };
  const find = (t: Target): Element | null => {
    let list: Element[];
    try {
      list = Array.from(doc.querySelectorAll(t.selector));
    } catch {
      return null;
    }
    if (list.length > 1 && t.text) list = list.filter((e) => (e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120) === t.text).concat(list);
    return list[0] ?? null;
  };
  const push = (s: Step) => {
    if (!replaying && steps.length < MAX_STEPS + 1) steps.push(s);
  };
  const onClick = (e: Event) => {
    const el = (e.target as Element | null)?.closest
      ? ((e.target as Element).closest("button, a, [role=button], [role=tab], [role=menuitem], input, select, label, [data-testid]") ?? (e.target as Element))
      : null;
    if (el) push({ action: "click", target: targetOf(el) });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) return; // typed text is not a step
    if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
    const mods = Object.fromEntries(
      (
        [
          ["alt", e.altKey],
          ["ctrl", e.ctrlKey],
          ["meta", e.metaKey],
          ["shift", e.shiftKey],
        ] as const
      ).filter(([, v]) => v),
    );
    const el = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
    push({ action: "key", key: e.key, ...(Object.keys(mods).length ? { mods } : {}), target: el ? targetOf(el) : null });
  };
  doc.addEventListener("click", onClick);
  doc.addEventListener("keydown", onKey);

  const title = () => {
    const d = doc.querySelector('[role="dialog"], [aria-modal="true"], dialog[open]');
    const h = d?.querySelector("h1, h2, h3, [aria-label]");
    return ((h?.textContent || h?.getAttribute("aria-label") || d?.getAttribute("aria-label") || "") as string).trim().slice(0, 120);
  };

  const capture = (id: string) => {
    const route = win.location.pathname + win.location.search + win.location.hash;
    const recipe = { route, state: null, steps: steps.slice() };
    const base = { type: "inspa:state-captured" as const, version: PROTOCOL_VERSION, id };
    if (steps.length > MAX_STEPS)
      return ctx.post({ ...base, ok: false, reason: "That is too many steps since the page loaded to pin: reload the screen and open the state again." });
    if (JSON.stringify(recipe).length > MAX_BYTES) return ctx.post({ ...base, ok: false, reason: "This state is too big to keep." });
    const t = title();
    ctx.post({ ...base, ok: true, recipe, ...(t ? { title: t } : {}), url: String(win.location.href) });
  };

  const waitFor = (t: Target) =>
    new Promise<Element | null>((resolve) => {
      const until = Date.now() + STEP_WAIT_MS;
      const tick = () => {
        const el = find(t);
        if (el || gone || Date.now() > until) return resolve(el);
        setTimeout(tick, POLL_MS);
      };
      tick();
    });

  const restore = async (id: string, recipe: { route: string; steps: Step[] }) => {
    const out = { type: "inspa:state-restored" as const, version: PROTOCOL_VERSION, id };
    replaying = true;
    try {
      const here = win.location.pathname + win.location.search + win.location.hash;
      if (recipe.route !== here) {
        win.history.pushState(null, "", recipe.route);
        win.dispatchEvent(new Event("popstate"));
      }
      for (let i = 0; i < recipe.steps.length; i++) {
        const s = recipe.steps[i]!;
        const el = s.target ? await waitFor(s.target) : doc.activeElement;
        if (!el) return ctx.post({ ...out, ok: false, reason: "unreachable", step: i });
        if (s.action === "click") (el as HTMLElement).click();
        else {
          const init = {
            key: s.key,
            bubbles: true,
            cancelable: true,
            altKey: !!s.mods?.alt,
            ctrlKey: !!s.mods?.ctrl,
            metaKey: !!s.mods?.meta,
            shiftKey: !!s.mods?.shift,
          };
          (el as HTMLElement).focus?.();
          el.dispatchEvent(new KeyboardEvent("keydown", init));
          el.dispatchEvent(new KeyboardEvent("keyup", init));
        }
        await new Promise((r) => setTimeout(r, 30));
      }
      ctx.post({ ...out, ok: true });
    } catch {
      ctx.post({ ...out, ok: false, reason: "invalid" });
    } finally {
      replaying = false;
    }
  };

  return {
    onMessage: {
      "inspa:capture-state": (data) => capture(data.id),
      "inspa:restore-state": (data) => void restore(data.id, data.recipe as unknown as { route: string; steps: Step[] }),
    },
    dispose: () => {
      gone = true;
      doc.removeEventListener("click", onClick);
      doc.removeEventListener("keydown", onKey);
    },
  };
}
