import { describe, expect, it } from "vitest";
import {
  FRAME_STATE_COMMANDS,
  FRAME_STATE_KINDS,
  type FrameState,
  FrameStateSchema,
  FrameStatesSchema,
  MAX_PIN_STEPS,
  MAX_RECIPE_BYTES,
  type StateRecipe,
} from "./index.js";

const recipe: StateRecipe = {
  route: "/invoices",
  state: "default",
  steps: [{ action: "click", target: { selector: "[data-testid=new-invoice]", src: "src/pages/Invoices.tsx:42:7", text: "New" } }],
};
const pinned = (id: string, base = "default"): FrameState => ({
  id,
  name: "New invoice modal",
  kind: "modal",
  source: { from: "pinned", base, recipe: { ...recipe, state: base } },
});

describe("frame states (#314, #440)", () => {
  it("has the kinds E04's state menu tells apart, drawer and loading included", () => {
    expect(FRAME_STATE_KINDS).toEqual(["data", "empty", "loading", "error", "modal", "drawer"]);
    const loading: FrameState = { id: "held", name: "Loading", kind: "loading", source: { from: "fixtures", name: "held" } };
    expect(FrameStateSchema.safeParse(loading).success).toBe(true);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-filters"), name: "Filters", kind: "drawer" }).success).toBe(true);
  });

  it("refuses a modal or drawer that is not pinned, and a pinned state that is neither", () => {
    expect(FrameStateSchema.safeParse(pinned("pin-a")).success).toBe(true);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), kind: "data" }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), kind: "loading" }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ id: "m", name: "Modal", kind: "modal", source: { from: "live" } }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ id: "d", name: "Drawer", kind: "drawer", source: { from: "live" } }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), name: "two\nlines" }).success).toBe(false);
  });

  it("carries a pinned state's recipe, and refuses one over 16 KB or over MAX_PIN_STEPS", () => {
    const step = recipe.steps[0] as StateRecipe["steps"][number];
    const tooMany = { ...recipe, steps: Array.from({ length: MAX_PIN_STEPS + 1 }, () => step) };
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), source: { ...pinned("pin-a").source, recipe: tooMany } }).success).toBe(false);
    // About 17 KB of UTF-8: five steps with long multibyte selectors, within the step cap but over the byte cap.
    const long = { action: "click" as const, target: { selector: "€".repeat(512), src: "€".repeat(512), text: "t" } };
    const big = { ...recipe, route: `/${"r".repeat(1000)}`, steps: Array.from({ length: 5 }, () => long) };
    const bytes = new TextEncoder().encode(JSON.stringify(big)).length;
    expect(bytes).toBeGreaterThan(MAX_RECIPE_BYTES);
    expect(bytes).toBeLessThan(18 * 1024);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), source: { ...pinned("pin-a").source, recipe: big } }).success).toBe(false);
  });

  it("marks an unreachable pinned state with its reason, and the step only for a failed replay", () => {
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), reachable: false, reason: "missing-base" }).success).toBe(true);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), reachable: false, reason: "unreachable", step: 0 }).success).toBe(true);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), reachable: false, reason: "unreachable" }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), reachable: false, reason: "timeout", step: 0 }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), reachable: false }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), reason: "timeout" }).success).toBe(false);
    const data = { id: "default", name: "Data", kind: "data", source: { from: "fixtures", name: "default" } };
    expect(FrameStateSchema.safeParse({ ...data, reachable: false, reason: "timeout" }).success).toBe(false);
  });

  it("refuses a report with repeated ids, an unknown current, or a pinned state over a pinned one", () => {
    const data: FrameState = { id: "default", name: "Data", kind: "data", source: { from: "fixtures", name: "default" } };
    const base = { frameId: "s1", route: "/invoices", current: "default" };
    expect(FrameStatesSchema.safeParse({ ...base, states: [data] }).success).toBe(true);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, data] }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data], current: "empty" }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [] }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, pinned("pin-a"), pinned("pin-b", "pin-a")] }).success).toBe(false);
  });

  it("keeps a pinned state over a missing base only as unreachable (missing-base)", () => {
    const data: FrameState = { id: "default", name: "Data", kind: "data", source: { from: "fixtures", name: "default" } };
    const base = { frameId: "s1", route: "/invoices", current: "default" };
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, pinned("pin-a", "gone")] }).success).toBe(false);
    const lost = { ...pinned("pin-a", "gone"), reachable: false as const, reason: "missing-base" as const };
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, lost] }).success).toBe(true);
  });

  it("has the four commands, each answering with the frame's whole report", () => {
    expect(Object.keys(FRAME_STATE_COMMANDS)).toEqual(["frames.states", "frames.state.show", "frames.state.pin", "frames.state.unpin"]);
    expect(FRAME_STATE_COMMANDS["frames.state.show"].request.safeParse({ frameId: "s1", stateId: "empty" }).success).toBe(true);
    expect(FRAME_STATE_COMMANDS["frames.state.show"].request.safeParse({ frameId: "s1", stateId: "Empty State" }).success).toBe(false);
    const pin = FRAME_STATE_COMMANDS["frames.state.pin"].request;
    const parsed = pin.safeParse({ frameId: "s1", name: "Wizard step 3", recipe });
    expect(parsed.success && parsed.data.kind).toBe("modal");
    expect(pin.safeParse({ frameId: "s1", name: "Filters", kind: "drawer", recipe }).success).toBe(true);
    expect(pin.safeParse({ frameId: "s1", name: "Filters", kind: "data", recipe }).success).toBe(false);
    expect(pin.safeParse({ frameId: "s1", name: "Wizard step 3", recipe: { ...recipe, steps: [] } }).success).toBe(false);
    for (const c of Object.values(FRAME_STATE_COMMANDS)) expect(c.response).toBe(FrameStatesSchema);
  });
});
