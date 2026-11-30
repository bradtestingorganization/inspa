// @vitest-environment happy-dom
// Pinned states (#440; master doc › E04 Frames › FR-10): the overlay records the clicks and keys since load, answers
// `inspa:capture-state` with a recipe, and replays one on `inspa:restore-state` after the app has drawn. Every message
// it posts is checked against the real `@inspa/protocol` schema. (happy-dom stands in for jsdom, as in every overlay test.)
import {
  MAX_PIN_STEPS,
  MAX_RECIPE_BYTES,
  StateCapturedMessageSchema,
  StateRestoredMessageSchema,
  type StateCapturedMessage,
  type StateRecipe,
  type StateRestoredMessage,
} from "@inspa/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import { RECIPE_MAX_BYTES, RECIPE_MAX_STEPS } from "../src/features/state-recipe.js";
import type { OverlayToUiMessage } from "../src/protocol.js";

const EDITOR = "http://localhost:5173";

/**
 * A tiny app: "New invoice" opens a dialog at step 1; "Next" goes to step 2; Enter in its customer field shows the
 * confirm panel. Its listeners live on `#root`, so replacing the body is a reload. `withNext: false` is the same app
 * after a code change removed the Next button.
 */
function mountApp({ withNext = true, drawn = true } = {}) {
  document.body.innerHTML = drawn ? `<div id="root"><h1>Invoices</h1><button data-testid="new-invoice">New invoice</button></div>` : `<div id="root"></div>`;
  const root = document.getElementById("root")!;
  root.addEventListener("click", (e) => {
    const t = (e.target as Element).closest("[data-testid]");
    if (t?.getAttribute("data-testid") === "new-invoice") {
      root.insertAdjacentHTML(
        "beforeend",
        `<div role="dialog" aria-modal="true" data-step="1"><h2>New invoice</h2><input data-testid="customer">${withNext ? `<button data-testid="next">Next</button>` : ""}</div>`,
      );
    } else if (t?.getAttribute("data-testid") === "next") {
      root.querySelector("[role=dialog]")!.setAttribute("data-step", "2");
    }
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.target as Element).matches("[data-testid=customer]")) {
      root.querySelector("[role=dialog]")!.insertAdjacentHTML("beforeend", `<section data-testid="confirm">Send to Globex?</section>`);
    }
  });
}

describe("pinned states in the overlay (#440, FR-10)", () => {
  let overlay: OverlayHandle | null = null;
  let sent: OverlayToUiMessage[] = [];

  const install = () => {
    overlay?.destroy();
    sent = [];
    overlay = installOverlay({ post: (m) => sent.push(m), mode: "off", storage: null });
  };
  const fromParent = (data: object, origin = EDITOR) =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...data }, origin, source: window.parent }));
  const captured = () => sent.filter((m) => m.type === "inspa:state-captured") as unknown as StateCapturedMessage[];
  const restored = () => sent.filter((m) => m.type === "inspa:state-restored") as unknown as StateRestoredMessage[];
  const capture = (id = "c1") => {
    fromParent({ type: "inspa:capture-state", id });
    const m = captured().find((c) => c.id === id);
    expect(m, "a capture answer").toBeDefined();
    expect(StateCapturedMessageSchema.safeParse(m).success).toBe(true);
    return m!;
  };
  const restore = async (recipe: unknown, id = "r1") => {
    fromParent({ type: "inspa:restore-state", id, recipe });
    await vi.waitFor(() => expect(restored().find((r) => r.id === id)).toBeDefined(), { timeout: 8000, interval: 20 });
    const m = restored().find((r) => r.id === id)!;
    expect(StateRestoredMessageSchema.safeParse(m).success, JSON.stringify(m)).toBe(true);
    return m;
  };
  const click = (sel: string) => (document.querySelector(sel) as HTMLElement).click();
  const key = (sel: string, k: string, init: KeyboardEventInit = {}) => {
    const el = document.querySelector(sel) as HTMLElement;
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  };
  /** Two clicks and a key: the dialog at step 2 with its confirm panel open. */
  const record = () => {
    click("[data-testid=new-invoice]");
    click("[data-testid=next]");
    key("[data-testid=customer]", "Enter");
  };

  afterEach(() => {
    overlay?.destroy();
    overlay = null;
    window.history.replaceState(null, "", "/");
  });

  it("keeps the protocol's caps (the overlay carries no zod, so it holds copies)", () => {
    expect(RECIPE_MAX_STEPS).toBe(MAX_PIN_STEPS);
    expect(RECIPE_MAX_BYTES).toBe(MAX_RECIPE_BYTES);
  });

  it("records two clicks and a key, captures them with the route and fixture, and replays them after a reload", async () => {
    window.history.replaceState(null, "", "/invoices?tab=overdue&__inspa_state=no-invoices");
    mountApp();
    install();
    record();
    key("[data-testid=customer]", "a"); // typed text is not a step
    key("[data-testid=customer]", "S", { metaKey: true, shiftKey: true }); // ⌘⇧S asks for the pin; not a step either
    const m = capture();
    expect(m.ok).toBe(true);
    expect(m.title).toBe("New invoice");
    expect(m.recipe).toEqual({
      route: "/invoices?tab=overdue",
      state: "no-invoices",
      steps: [
        { action: "click", target: { selector: '[data-testid="new-invoice"]', src: null, text: "New invoice" } },
        { action: "click", target: { selector: '[data-testid="next"]', src: null, text: "Next" } },
        { action: "key", key: "Enter", target: { selector: '[data-testid="customer"]', src: null } },
      ],
    } satisfies StateRecipe);

    // Reload: a fresh page and a fresh overlay, nothing open.
    mountApp();
    install();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    const r = await restore(m.recipe);
    expect(r).toMatchObject({ ok: true });
    const dialog = document.querySelector("[role=dialog]");
    expect(dialog?.getAttribute("data-step")).toBe("2");
    expect(dialog?.querySelector("[data-testid=confirm]")?.textContent).toBe("Send to Globex?");
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);

    // The replayed steps count as recorded: pinning from here keeps them (Re-record, or a deeper state).
    expect(capture("c2").recipe?.steps).toHaveLength(3);
  }, 15000);

  it("answers unreachable with the step's index when a code change removed that step's element", async () => {
    window.history.replaceState(null, "", "/invoices");
    mountApp();
    install();
    record();
    const { recipe } = capture();

    mountApp({ withNext: false }); // Next is gone
    install();
    const t0 = Date.now();
    const r = await restore(recipe);
    expect(r).toEqual({ type: "inspa:state-restored", version: 1, id: "r1", ok: false, reason: "unreachable", step: 1 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(3500); // it waited for the element before giving up
  }, 15000);

  it("goes to the recipe's route first (keeping the frame's state), firing popstate for the app's router", async () => {
    window.history.replaceState(null, "", "/customers?__inspa_state=empty");
    mountApp();
    install();
    const pops: string[] = [];
    const onPop = () => pops.push(window.location.pathname + window.location.search);
    window.addEventListener("popstate", onPop);
    try {
      const r = await restore({
        route: "/invoices?tab=paid",
        state: "empty",
        steps: [{ action: "click", target: { selector: '[data-testid="new-invoice"]', src: null } }],
      });
      expect(r.ok).toBe(true);
      expect(pops).toEqual(["/invoices?tab=paid&__inspa_state=empty"]);
      expect(document.querySelector("[role=dialog]")).not.toBeNull();
    } finally {
      window.removeEventListener("popstate", onPop);
    }
  }, 15000);

  it("starts the recipe over on the route a step moved to", () => {
    window.history.replaceState(null, "", "/");
    mountApp();
    install();
    click("[data-testid=new-invoice]");
    window.history.pushState(null, "", "/invoices"); // the app followed a link
    click("[data-testid=new-invoice]");
    const { recipe } = capture();
    expect(recipe?.route).toBe("/invoices");
    expect(recipe?.state).toBeNull();
    expect(recipe?.steps).toHaveLength(1);
  });

  it("refuses to pin more steps than a recipe keeps, and ignores clicks on the overlay's own chrome", () => {
    window.history.replaceState(null, "", "/invoices");
    mountApp();
    install();
    const chrome = document.querySelector("[data-inspa-overlay]");
    expect(chrome).not.toBeNull();
    (chrome as HTMLElement).click();
    expect(capture("c0").recipe?.steps).toEqual([]);
    for (let i = 0; i <= MAX_PIN_STEPS; i++) click("h1");
    const m = capture();
    expect(m.ok).toBe(false);
    expect(m.reason).toMatch(/too many steps/i);
  });

  it("answers a capture only to an http(s) origin, since it carries page text", () => {
    mountApp();
    install();
    fromParent({ type: "inspa:capture-state", id: "c1" }, "null");
    expect(captured()).toEqual([]);
  });

  it("answers invalid for a recipe it can't replay, and timeout when the app never draws", async () => {
    mountApp();
    install();
    expect(await restore({ route: "invoices", state: null, steps: [] }, "bad")).toMatchObject({ ok: false, reason: "invalid" });
    expect(await restore({ route: "/", state: null, steps: [{ action: "hover" }] }, "bad2")).toMatchObject({ ok: false, reason: "invalid" });

    mountApp({ drawn: false }); // React has not drawn into #root yet, and never will
    install();
    expect(await restore({ route: "/", state: null, steps: [{ action: "click", target: { selector: "#x", src: null } }] })).toEqual({
      type: "inspa:state-restored",
      version: 1,
      id: "r1",
      ok: false,
      reason: "timeout",
    });
  }, 15000);
});
