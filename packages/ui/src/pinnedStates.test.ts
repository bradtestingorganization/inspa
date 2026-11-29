/**
 * Pinned states (#234): the canvas model (canvasModel.ts `pinState`, `pinnedFrames`, parse) and the stubbed
 * capture / restore messages (./stateRecipe.ts) against the fake overlay (./MockStateOverlay.ts).
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  boundsOf,
  defaultPinnedName,
  MAX_PINNED_STATES,
  parseDoc,
  pinnedFrames,
  pinState,
  removePinnedState,
  renamePinnedState,
  type Screen,
  setScreenStates,
  stateFrames,
  type WorkspaceDoc,
} from "./canvasModel.js";
import { MockStateOverlay } from "./MockStateOverlay.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { CAPTURE_STATE, captureState, isStateRecipe, MAX_RECIPE_CHARS, restoreState, routeOf, STATE_RESTORED } from "./stateRecipe.js";

const S1: Screen = { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Invoices" };
const S2: Screen = { id: "s2", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 };
const DOC: WorkspaceDoc = { schemaVersion: 2, screens: [S1, S2] };
const PIN = { name: "Invoices · New invoice modal", route: "/invoices", recipe: { clicks: ["New invoice"] } };

describe("pinned states in the canvas model", () => {
  it("pinState adds a named pin to the screen and makes room in the row", () => {
    const r = pinState(DOC, "s1", PIN)!;
    expect(r.id).toBe("p1");
    expect(r.doc.screens[0]!.pinned).toEqual([{ id: "p1", ...PIN }]);
    // The row now reaches past where s2 was: s2 moved right of it.
    const [f] = pinnedFrames(r.doc.screens[0]!);
    expect(f).toMatchObject({ screen: "s1", x: 1340, y: 0, w: 640, h: 400 });
    expect(r.doc.screens[1]!.x).toBeGreaterThanOrEqual(f!.x + f!.w + 120);
    expect(boundsOf(r.doc.screens.slice(0, 1))!.w).toBe(1340 + 640);
  });

  it("pins come after the screen's data-state frames, in order, with fresh ids", () => {
    let doc = setScreenStates(DOC, "s1", ["empty", "loading"]);
    doc = pinState(doc, "s1", PIN)!.doc;
    const second = pinState(doc, "s1", { ...PIN, name: "Wizard step 3" })!;
    expect(second.id).toBe("p2");
    const s = second.doc.screens[0]!;
    const last = stateFrames(s).at(-1)!;
    const pins = pinnedFrames(s);
    expect(pins.map((p) => p.pin.name)).toEqual(["Invoices · New invoice modal", "Wizard step 3"]);
    expect(pins[0]!.x).toBe(last.x + last.w + 60);
    expect(pins[1]!.x).toBe(pins[0]!.x + pins[0]!.w + 60);
    // Turning the States control off keeps the pins, now first in the row.
    const off = setScreenStates(second.doc, "s1", null);
    expect(pinnedFrames(off.screens[0]!)[0]!.x).toBe(1340);
  });

  it("refuses a pin with no name, a bad route, a recipe that can't be kept, or past the limit", () => {
    expect(pinState(DOC, "s1", { ...PIN, name: "  " })).toBeNull();
    expect(pinState(DOC, "s1", { ...PIN, route: "invoices" })).toBeNull();
    expect(pinState(DOC, "s1", { ...PIN, recipe: undefined })).toBeNull();
    expect(pinState(DOC, "s1", { ...PIN, recipe: "x".repeat(MAX_RECIPE_CHARS) })).toBeNull();
    expect(pinState(DOC, "nope", PIN)).toBeNull();
    let doc = DOC;
    for (let i = 0; i < MAX_PINNED_STATES; i++) doc = pinState(doc, "s1", PIN)!.doc;
    expect(pinState(doc, "s1", PIN)).toBeNull();
  });

  it("rename and remove", () => {
    const { doc } = pinState(DOC, "s1", PIN)!;
    const renamed = renamePinnedState(doc, "s1", "p1", "  Invoices ·   Wizard step 3 ");
    expect(renamed.screens[0]!.pinned![0]!.name).toBe("Invoices · Wizard step 3");
    expect(renamePinnedState(doc, "s1", "p1", "")).toBe(doc);
    const removed = removePinnedState(renamed, "s1", "p1");
    expect(removed.screens[0]!.pinned).toBeUndefined();
    expect(removePinnedState(removed, "s1", "p1")).toBe(removed);
  });

  it("is saved with the canvas: parseDoc reads pins back, and drops malformed ones", () => {
    const { doc } = pinState(DOC, "s1", PIN)!;
    expect(parseDoc(JSON.parse(JSON.stringify(doc))).screens[0]!.pinned).toEqual([{ id: "p1", ...PIN }]);
    const raw = {
      schemaVersion: 2,
      screens: [
        {
          ...S1,
          pinned: [
            { id: "p1", name: "Ok", route: "/invoices", recipe: { a: 1 } },
            { id: "p1", name: "Duplicate id", route: "/invoices", recipe: 1 },
            { id: "p2", name: "", route: "/invoices", recipe: 1 },
            { id: "p3", name: "No route", route: "invoices", recipe: 1 },
            { id: "p4", name: "No recipe", route: "/invoices" },
            "junk",
          ],
        },
      ],
    };
    expect(parseDoc(raw).screens[0]!.pinned).toEqual([{ id: "p1", name: "Ok", route: "/invoices", recipe: { a: 1 } }]);
    expect(parseDoc({ ...raw, screens: [{ ...S1, pinned: [] }] }).screens[0]!.pinned).toBeUndefined();
  });

  it("offers the screen's title and the open dialog's as the name", () => {
    expect(defaultPinnedName(S1, "New invoice modal")).toBe("Invoices · New invoice modal");
    expect(defaultPinnedName(S2, null)).toBe("/settings · Pinned state");
  });
});

describe("capture and restore messages (stub, #234)", () => {
  let frame: HTMLIFrameElement;
  afterEach(() => frame?.remove());
  const win = () => {
    frame = document.createElement("iframe");
    document.body.append(frame);
    return frame.contentWindow!;
  };

  it("capture returns the overlay's recipe, title and page", async () => {
    const w = win();
    const app = new MockStateOverlay(w, { capture: { recipe: { steps: [1] }, title: " New invoice ", url: "http://localhost:5173/invoices?x=1" } });
    const r = await captureState(w);
    expect(r).toEqual({ ok: true, recipe: { steps: [1] }, title: "New invoice", url: "http://localhost:5173/invoices?x=1" });
    expect(app.asked).toEqual([{ type: CAPTURE_STATE, id: expect.any(String) }]);
    expect(routeOf(r.ok ? r.url : null)).toBe("/invoices?x=1");
  });

  it("capture says why it failed, or that the app didn't answer", async () => {
    const w = win();
    const app = new MockStateOverlay(w, { capture: { fail: "Nothing is open." } });
    expect(await captureState(w)).toEqual({ ok: false, reason: "Nothing is open." });
    app.set({ capture: "silent" });
    const r = await captureState(w, 20);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/didn't answer/);
  });

  it("restore sends the recipe and reads ok / failed; answers from another window or id are ignored", async () => {
    const w = win();
    const app = new MockStateOverlay(w);
    expect(await restoreState(w, { clicks: ["New invoice"] })).toEqual({ ok: true });
    expect(app.restores[0]!.recipe).toEqual({ clicks: ["New invoice"] });
    app.set({ restore: { fail: "Gone." } });
    expect(await restoreState(w, 1)).toEqual({ ok: false, reason: "Gone." });
    app.set({ restore: "silent" });
    const pending = restoreState(w, 1, 30);
    const id = app.restores.at(-1)!.id;
    window.dispatchEvent(new MessageEvent("message", { data: { type: STATE_RESTORED, version: PROTOCOL_VERSION, id, ok: true }, source: window }));
    window.dispatchEvent(new MessageEvent("message", { data: { type: STATE_RESTORED, version: PROTOCOL_VERSION, id: "other", ok: true }, source: w }));
    expect((await pending).ok).toBe(false);
  });

  it("a recipe is any JSON value up to the size limit", () => {
    expect(isStateRecipe(null)).toBe(true);
    expect(isStateRecipe({ a: [1, "b"] })).toBe(true);
    expect(isStateRecipe(undefined)).toBe(false);
    expect(isStateRecipe(() => 1)).toBe(false);
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(isStateRecipe(loop)).toBe(false);
  });
});
