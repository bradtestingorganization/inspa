import { describe, expect, it } from "vitest";
import {
  MAX_PIN_STEPS,
  MAX_RECIPE_BYTES,
  OverlayToUiMessageSchema,
  PROTOCOL_VERSION,
  type RecipeStep,
  StateCapturedMessageSchema,
  StateRecipeSchema,
  StateRestoredMessageSchema,
  UiToOverlayMessageSchema,
} from "../index.js";

const version = PROTOCOL_VERSION;
const click: RecipeStep = { action: "click", target: { selector: "[data-testid=new-invoice]", src: "src/Invoices.tsx:12:5", text: "New invoice" } };
const key: RecipeStep = { action: "key", key: "Enter", mods: { shift: true }, target: null };
const recipe = { route: "/invoices?tab=overdue", state: "no-invoices", steps: [click, click, key] };

describe("state recipe (FR-10)", () => {
  it("records the route, the state it ran over and the clicks and keys, and survives JSON", () => {
    expect(StateRecipeSchema.parse(JSON.parse(JSON.stringify(recipe)))).toEqual(recipe);
    expect(StateRecipeSchema.parse({ route: "/", state: null, steps: [] })).toEqual({ route: "/", state: null, steps: [] });
  });

  it("refuses a route that is not a path, a bad state id or an unknown action", () => {
    expect(StateRecipeSchema.safeParse({ ...recipe, route: "invoices" }).success).toBe(false);
    expect(StateRecipeSchema.safeParse({ ...recipe, state: "No Invoices" }).success).toBe(false);
    expect(StateRecipeSchema.safeParse({ ...recipe, steps: [{ action: "hover", target: click.target }] }).success).toBe(false);
    expect(StateRecipeSchema.safeParse({ ...recipe, steps: [{ action: "click", target: { selector: "", src: null } }] }).success).toBe(false);
  });

  it(`keeps at most ${MAX_PIN_STEPS} steps`, () => {
    expect(StateRecipeSchema.safeParse({ ...recipe, steps: Array(MAX_PIN_STEPS).fill(click) }).success).toBe(true);
    expect(StateRecipeSchema.safeParse({ ...recipe, steps: Array(MAX_PIN_STEPS + 1).fill(click) }).success).toBe(false);
  });

  it("refuses a 17 KB recipe, though every field is within its own limit", () => {
    // "é" is one character to the field limits and two bytes of UTF-8, so only the byte cap catches this.
    const wide = (n: number) => "é".repeat(n);
    const step: RecipeStep = { action: "click", target: { selector: wide(512), src: wide(512), text: wide(120) } };
    const steps = Array(6).fill(step);
    const withRoute = (bytes: number) => {
      const r = { route: "/", state: null, steps };
      const pad = bytes - new TextEncoder().encode(JSON.stringify(r)).length;
      return { ...r, route: `/${wide(Math.floor(pad / 2))}${"r".repeat(pad % 2)}` };
    };
    const at17 = withRoute(17 * 1024);
    expect(new TextEncoder().encode(JSON.stringify(at17)).length).toBe(17 * 1024);
    expect(at17.route.length).toBeLessThanOrEqual(2048);
    expect(StateRecipeSchema.safeParse(at17).success).toBe(false);
    expect(StateRecipeSchema.safeParse(withRoute(MAX_RECIPE_BYTES)).success).toBe(true);
    expect(StateRecipeSchema.safeParse(withRoute(MAX_RECIPE_BYTES + 1)).success).toBe(false);
  });
});

describe("capture and restore messages", () => {
  it("parse in their directions", () => {
    const capture = { type: "inspa:capture-state", version, id: "c1" };
    const restore = { type: "inspa:restore-state", version, id: "r1", recipe };
    expect(UiToOverlayMessageSchema.parse(capture)).toEqual(capture);
    expect(UiToOverlayMessageSchema.parse(restore)).toEqual(restore);
    expect(OverlayToUiMessageSchema.safeParse(capture).success).toBe(false);

    const captured = { type: "inspa:state-captured", version, id: "c1", ok: true, recipe, title: "New invoice", url: "http://localhost:5173/invoices" };
    const restored = { type: "inspa:state-restored", version, id: "r1", ok: true };
    expect(OverlayToUiMessageSchema.parse(captured)).toEqual(captured);
    expect(OverlayToUiMessageSchema.parse(restored)).toEqual(restored);
    expect(UiToOverlayMessageSchema.safeParse(restored).success).toBe(false);
  });

  it("a capture carries a recipe exactly when it is ok", () => {
    const base = { type: "inspa:state-captured", version, id: "c1" };
    expect(StateCapturedMessageSchema.safeParse({ ...base, ok: false, reason: "more than 8 steps since load" }).success).toBe(true);
    expect(StateCapturedMessageSchema.safeParse({ ...base, ok: true }).success).toBe(false);
    expect(StateCapturedMessageSchema.safeParse({ ...base, ok: false, recipe }).success).toBe(false);
  });

  it('an unreachable step answers ok: false, reason "unreachable" and its index', () => {
    const base = { type: "inspa:state-restored", version, id: "r1" };
    const unreachable = { ...base, ok: false, reason: "unreachable", step: 2 };
    expect(StateRestoredMessageSchema.parse(unreachable)).toEqual(unreachable);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: false, reason: "timeout" }).success).toBe(true);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: false }).success).toBe(false);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: true, reason: "unreachable" }).success).toBe(false);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: false, reason: "unreachable" }).success).toBe(false);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: false, reason: "timeout", step: 0 }).success).toBe(false);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: true, step: 0 }).success).toBe(false);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: false, reason: "unreachable", step: MAX_PIN_STEPS }).success).toBe(false);
    expect(StateRestoredMessageSchema.safeParse({ ...base, ok: false, reason: "gone" }).success).toBe(false);
  });
});
