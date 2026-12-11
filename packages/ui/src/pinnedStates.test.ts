/**
 * Pinned states (#234, FR-10): the canvas model (canvasModel.ts `pinState`, `pinnedFrames`, parse) in the daemon's
 * shape, and the capture / restore messages (./stateRecipe.ts) in `@inspa/protocol`'s shapes against the fake overlay
 * (./MockStateOverlay.ts). Restored from git history after #885 deleted it with editor 1, and moved off the stub.
 */
import { MAX_PIN_STEPS, MAX_RECIPE_BYTES as PROTOCOL_MAX_RECIPE_BYTES, StateRecipeSchema } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundsOf,
  defaultPinnedName,
  isPinId,
  MAX_PINNED_STATES,
  newPinId,
  parseDoc,
  pinnedFrames,
  pinState,
  removePinnedState,
  renamePinnedState,
  rerecordPinnedState,
  type Screen,
  setScreenStates,
  STATE_GAP,
  stateFrames,
  type WorkspaceDoc,
} from "./canvasModel.js";
import { MOCK_RECIPE, MockStateOverlay } from "./MockStateOverlay.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { CAPTURE_STATE, captureState, isStateRecipe, MAX_RECIPE_BYTES, MAX_RECIPE_STEPS, restoreState, routeOf, STATE_RESTORED } from "./stateRecipe.js";

const S1: Screen = { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Invoices" };
const S2: Screen = { id: "s2", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 };
const DOC: WorkspaceDoc = { schemaVersion: 2, screens: [S1, S2] };
const PIN = { name: "Invoices · New invoice modal", route: "/invoices", recipe: MOCK_RECIPE };
const click = (selector: string) => ({ action: "click" as const, target: { selector, src: null } });

describe("pinned states in the canvas model", () => {
  it("rerecordPinnedState swaps the route and recipe of the same pin: same id, name, kind and place, never a new pin (FR-10 Re-record)", () => {
    const first = pinState(DOC, "s1", PIN)!;
    const doc = pinState(first.doc, "s1", { ...PIN, name: "Wizard step 3" })!.doc;
    const recipe = { ...MOCK_RECIPE, route: "/invoices?tab=overdue", steps: [click("#export")] };
    const next = rerecordPinnedState(doc, "s1", first.id, { route: "/invoices?tab=overdue", recipe })!;
    const pins = next.screens[0]!.pinned!;
    expect(pins).toHaveLength(2);
    expect(pins[0]).toEqual({ id: first.id, name: PIN.name, kind: "modal", route: "/invoices?tab=overdue", recipe });
    expect(pins[1]).toEqual(doc.screens[0]!.pinned![1]);
    expect(pinnedFrames(next.screens[0]!).map((f) => f.x)).toEqual(pinnedFrames(doc.screens[0]!).map((f) => f.x));
    expect(next.screens[1]).toBe(doc.screens[1]);
    // No such pin, another screen's pin, a bad route or a recipe the overlay can't replay: nothing to save.
    expect(rerecordPinnedState(doc, "s1", "pin-nope-000000", { route: "/invoices", recipe })).toBeNull();
    expect(rerecordPinnedState(doc, "s2", first.id, { route: "/invoices", recipe })).toBeNull();
    expect(rerecordPinnedState(doc, "s1", first.id, { route: "//evil.example/x", recipe })).toBeNull();
    expect(rerecordPinnedState(doc, "s1", first.id, { route: "/invoices", recipe: { clicks: [] } as never })).toBeNull();
  });

  it("pinState adds a named pin with a daemon-style id to the screen and makes room in the row", () => {
    const r = pinState(DOC, "s1", PIN)!;
    expect(r.id).toMatch(/^pin-invoices-new-invoice-modal-[0-9a-f]{6}$/);
    expect(isPinId(r.id)).toBe(true);
    expect(r.doc.screens[0]!.pinned).toEqual([{ id: r.id, kind: "modal", ...PIN }]);
    // The row now reaches past where s2 was: s2 moved right of it.
    const [f] = pinnedFrames(r.doc.screens[0]!);
    expect(f).toMatchObject({ screen: "s1", x: 1280 + STATE_GAP, y: 0, w: 640, h: 400 });
    expect(r.doc.screens[1]!.x).toBeGreaterThanOrEqual(f!.x + f!.w + 120);
    expect(boundsOf(r.doc.screens.slice(0, 1))!.w).toBe(1280 + STATE_GAP + 640);
  });

  it("keeps a drawer's kind, and ids are unique across the workspace", () => {
    const a = pinState(DOC, "s1", { ...PIN, kind: "drawer" })!;
    expect(a.doc.screens[0]!.pinned![0]!.kind).toBe("drawer");
    const b = pinState(a.doc, "s2", PIN)!;
    expect(b.id).not.toBe(a.id);
    expect(newPinId("")).toMatch(/^pin-[0-9a-f]{6}$/);
    expect(newPinId("Ünïcode — only!!")).toMatch(/^pin-n-code-only-[0-9a-f]{6}$/);
    expect(isPinId(newPinId("x".repeat(200)))).toBe(true);
  });

  it("pins come after the screen's data-state frames, in order", () => {
    let doc = setScreenStates(DOC, "s1", ["empty", "loading"]);
    doc = pinState(doc, "s1", PIN)!.doc;
    const second = pinState(doc, "s1", { ...PIN, name: "Wizard step 3" })!;
    const s = second.doc.screens[0]!;
    const last = stateFrames(s).at(-1)!;
    const pins = pinnedFrames(s);
    expect(pins.map((p) => p.pin.name)).toEqual(["Invoices · New invoice modal", "Wizard step 3"]);
    expect(pins[0]!.x).toBe(last.x + last.w + STATE_GAP);
    expect(pins[1]!.x).toBe(pins[0]!.x + pins[0]!.w + STATE_GAP);
    // Turning the States control off keeps the pins, now first in the row.
    const off = setScreenStates(second.doc, "s1", null);
    expect(pinnedFrames(off.screens[0]!)[0]!.x).toBe(1280 + STATE_GAP);
  });

  it("refuses a pin with no name, a bad route, a recipe the overlay can't replay, or past the limit", () => {
    expect(pinState(DOC, "s1", { ...PIN, name: "  " })).toBeNull();
    expect(pinState(DOC, "s1", { ...PIN, route: "invoices" })).toBeNull();
    expect(pinState(DOC, "s1", { ...PIN, route: "//evil.example/x" })).toBeNull();
    expect(pinState(DOC, "s1", { ...PIN, recipe: undefined as never })).toBeNull();
    expect(pinState(DOC, "s1", { ...PIN, recipe: { clicks: ["New invoice"] } as never })).toBeNull();
    expect(pinState(DOC, "nope", PIN)).toBeNull();
    let doc = DOC;
    for (let i = 0; i < MAX_PINNED_STATES; i++) doc = pinState(doc, "s1", PIN)!.doc;
    expect(pinState(doc, "s1", PIN)).toBeNull();
  });

  it("rename and remove", () => {
    const { doc, id } = pinState(DOC, "s1", PIN)!;
    const renamed = renamePinnedState(doc, "s1", id, "  Invoices ·   Wizard step 3 ");
    expect(renamed.screens[0]!.pinned![0]!.name).toBe("Invoices · Wizard step 3");
    expect(renamePinnedState(doc, "s1", id, "")).toBe(doc);
    const removed = removePinnedState(renamed, "s1", id);
    expect(removed.screens[0]!.pinned).toBeUndefined();
    expect(removePinnedState(removed, "s1", id)).toBe(removed);
  });

  it("is saved with the canvas: parseDoc reads pins back in the daemon's shape, and drops malformed ones", () => {
    const { doc, id } = pinState(DOC, "s1", PIN)!;
    expect(parseDoc(JSON.parse(JSON.stringify(doc))).screens[0]!.pinned).toEqual([{ id, kind: "modal", ...PIN }]);
    const raw = {
      schemaVersion: 2,
      screens: [
        {
          ...S1,
          pinned: [
            { id: "pin-ok", name: "Ok", route: "/invoices", recipe: MOCK_RECIPE },
            { id: "pin-ok", name: "Duplicate id", route: "/invoices", recipe: MOCK_RECIPE },
            { id: "p1", name: "An editor-1 id the daemon drops", route: "/invoices", recipe: MOCK_RECIPE },
            { id: "pin-a", name: "", route: "/invoices", recipe: MOCK_RECIPE },
            { id: "pin-b", name: "No route", route: "invoices", recipe: MOCK_RECIPE },
            { id: "pin-c", name: "No recipe", route: "/invoices" },
            { id: "pin-d", name: "Opaque recipe", route: "/invoices", recipe: { a: 1 } },
            { id: "pin-e", name: "Bad kind", kind: "toast", route: "/invoices", recipe: MOCK_RECIPE },
            { id: "pin-f", name: "Drawer", kind: "drawer", route: "/invoices", recipe: MOCK_RECIPE },
            "junk",
          ],
        },
      ],
    };
    expect(parseDoc(raw).screens[0]!.pinned).toEqual([
      { id: "pin-ok", name: "Ok", kind: "modal", route: "/invoices", recipe: MOCK_RECIPE },
      { id: "pin-f", name: "Drawer", kind: "drawer", route: "/invoices", recipe: MOCK_RECIPE },
    ]);
    expect(parseDoc({ ...raw, screens: [{ ...S1, pinned: [] }] }).screens[0]!.pinned).toBeUndefined();
  });

  it("offers the screen's title and the open dialog's as the name", () => {
    expect(defaultPinnedName(S1, "New invoice modal")).toBe("Invoices · New invoice modal");
    expect(defaultPinnedName(S2, null)).toBe("/settings · Pinned state");
  });
});

describe("a recipe is @inspa/protocol's StateRecipe", () => {
  const cases: Array<[string, unknown]> = [
    ["the mock recipe", MOCK_RECIPE],
    ["no steps, over a fixture", { route: "/invoices?tab=overdue", state: "no-invoices", steps: [] }],
    ["a key with mods on nothing", { route: "/", state: null, steps: [{ action: "key", key: "Escape", mods: { shift: true }, target: null }] }],
    ["a key on an element", { route: "/", state: null, steps: [{ action: "key", key: "Enter", target: { selector: "#a", src: "a.tsx:1:1", text: "" } }] }],
    ["the most steps", { route: "/", state: null, steps: Array.from({ length: MAX_PIN_STEPS }, (_, i) => click(`#s${i}`)) }],
    ["one step too many", { route: "/", state: null, steps: Array.from({ length: MAX_PIN_STEPS + 1 }, (_, i) => click(`#s${i}`)) }],
    ["no route", { state: null, steps: [] }],
    ["a relative route", { route: "invoices", state: null, steps: [] }],
    ["a bad state id", { route: "/", state: "No Invoices", steps: [] }],
    ["no state", { route: "/", steps: [] }],
    ["an empty selector", { route: "/", state: null, steps: [click("")] }],
    ["an unknown action", { route: "/", state: null, steps: [{ action: "scroll", target: { selector: "#a", src: null } }] }],
    ["a key without its key", { route: "/", state: null, steps: [{ action: "key", key: "", target: null }] }],
    ["a mod that isn't a flag", { route: "/", state: null, steps: [{ action: "key", key: "a", mods: { meta: 1 }, target: null }] }],
    ["a long text", { route: "/", state: null, steps: [{ action: "click", target: { selector: "#a", src: null, text: "x".repeat(121) } }] }],
    [
      "too big",
      {
        route: `/${"é".repeat(2000)}`,
        state: null,
        steps: Array.from({ length: MAX_PIN_STEPS }, () => ({
          action: "click",
          target: { selector: "x".repeat(512), src: "é".repeat(512), text: "é".repeat(120) },
        })),
      },
    ],
    ["opaque JSON", { clicks: ["New invoice"] }],
    ["null", null],
    ["an array", []],
  ];
  it.each(cases)("%s: the editor's check agrees with the protocol schema", (_name, v) => {
    expect(isStateRecipe(v)).toBe(StateRecipeSchema.safeParse(v).success);
  });

  it("the limits match the protocol's", () => {
    expect(MAX_RECIPE_STEPS).toBe(MAX_PIN_STEPS);
    expect(MAX_RECIPE_BYTES).toBe(PROTOCOL_MAX_RECIPE_BYTES);
    expect(isStateRecipe(MOCK_RECIPE)).toBe(true);
    expect(isStateRecipe(cases.find((c) => c[0] === "too big")![1])).toBe(false);
  });
});

describe("capture and restore messages (@inspa/protocol, #440)", () => {
  let frame: HTMLIFrameElement;
  afterEach(() => frame?.remove());
  const win = () => {
    frame = document.createElement("iframe");
    document.body.append(frame);
    return frame.contentWindow!;
  };

  it("capture returns the overlay's recipe, title and page", async () => {
    const w = win();
    const app = new MockStateOverlay(w, { capture: { recipe: MOCK_RECIPE, title: " New invoice ", url: "http://localhost:5173/invoices?x=1" } });
    const r = await captureState(w);
    expect(r).toEqual({ ok: true, recipe: MOCK_RECIPE, title: "New invoice", url: "http://localhost:5173/invoices?x=1" });
    expect(app.asked).toEqual([{ type: CAPTURE_STATE, id: expect.any(String) }]);
    expect(routeOf(r.ok ? r.url : null)).toBe("/invoices?x=1");
  });

  it("capture says why it failed, that the app didn't answer, or that its recipe can't be kept", async () => {
    const w = win();
    const app = new MockStateOverlay(w, { capture: { fail: "Nothing is open." } });
    expect(await captureState(w)).toEqual({ ok: false, reason: "Nothing is open." });
    app.set({ capture: { recipe: { clicks: ["New invoice"] } } });
    const bad = await captureState(w);
    expect(!bad.ok && bad.reason).toMatch(/can't be kept/);
    app.set({ capture: "silent" });
    const r = await captureState(w, 20);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/didn't answer/);
  });

  it("restore sends the recipe and reads ok, or the protocol's reason and step", async () => {
    const w = win();
    const app = new MockStateOverlay(w);
    expect(await restoreState(w, MOCK_RECIPE)).toEqual({ ok: true });
    expect(app.restores[0]!.recipe).toEqual(MOCK_RECIPE);
    app.set({ restore: { fail: "unreachable", step: 2 } });
    expect(await restoreState(w, MOCK_RECIPE)).toEqual({
      ok: false,
      reason: "Couldn't reach this state: step 3 isn't on the screen any more.",
      failure: "unreachable",
      step: 2,
    });
    app.set({ restore: { fail: "timeout" } });
    expect(await restoreState(w, MOCK_RECIPE)).toMatchObject({ ok: false, failure: "timeout", step: null });
    app.set({ restore: { fail: "invalid" } });
    expect(await restoreState(w, MOCK_RECIPE)).toMatchObject({ ok: false, failure: "invalid", step: null });
  });

  it("restore ignores answers from another window or id, and says when the app never answers", async () => {
    const w = win();
    const app = new MockStateOverlay(w, { restore: "silent" });
    const pending = restoreState(w, MOCK_RECIPE, 30);
    const id = app.restores.at(-1)!.id;
    window.dispatchEvent(new MessageEvent("message", { data: { type: STATE_RESTORED, version: PROTOCOL_VERSION, id, ok: true }, source: window }));
    window.dispatchEvent(new MessageEvent("message", { data: { type: STATE_RESTORED, version: PROTOCOL_VERSION, id: "other", ok: true }, source: w }));
    const r = await pending;
    expect(r).toMatchObject({ ok: false, failure: null, step: null });
    expect(!r.ok && r.reason).toMatch(/didn't answer/);
  });
});
