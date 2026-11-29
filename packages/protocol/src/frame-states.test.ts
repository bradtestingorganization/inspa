import { describe, expect, it } from "vitest";
import { FRAME_STATE_COMMANDS, FRAME_STATE_KINDS, type FrameState, FrameStateSchema, FrameStatesSchema } from "./index.js";

const anchor = { src: "src/pages/Invoices.tsx:42", component: "NewInvoiceButton", cssPath: null, text: "New" };
const root = { src: "src/components/InvoiceModal.tsx:8", component: "InvoiceModal", cssPath: null, text: null };
const pinned = (id: string, base = "default"): FrameState => ({
  id,
  name: "New invoice modal",
  kind: "modal",
  source: { from: "pinned", base, open: [{ action: "click", target: anchor }], root },
});

describe("frame states (#314)", () => {
  it("has the four kinds the header and the Screens filter use", () => {
    expect(FRAME_STATE_KINDS).toEqual(["data", "empty", "error", "modal"]);
  });

  it("refuses a modal that is not pinned, a pinned state that is not a modal, and an anchor with nothing in it", () => {
    expect(FrameStateSchema.safeParse(pinned("pin-a")).success).toBe(true);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), kind: "data" }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ id: "m", name: "Modal", kind: "modal", source: { from: "live" } }).success).toBe(false);
    const blank = { src: null, component: null, cssPath: null, text: null };
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), source: { ...pinned("pin-a").source, root: blank } }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), name: "two\nlines" }).success).toBe(false);
  });

  it("refuses a report with repeated ids, an unknown current, or a pinned state over a modal", () => {
    const data: FrameState = { id: "default", name: "Data", kind: "data", source: { from: "fixtures", name: "default" } };
    const base = { frameId: "s1", route: "/invoices", current: "default" };
    expect(FrameStatesSchema.safeParse({ ...base, states: [data] }).success).toBe(true);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, data] }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data], current: "empty" }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [] }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, pinned("pin-a"), pinned("pin-b", "pin-a")] }).success).toBe(false);
  });

  it("has the four commands, each answering with the frame's whole report", () => {
    expect(Object.keys(FRAME_STATE_COMMANDS)).toEqual(["frames.states", "frames.state.show", "frames.state.pin", "frames.state.unpin"]);
    expect(FRAME_STATE_COMMANDS["frames.state.show"].request.safeParse({ frameId: "s1", stateId: "empty" }).success).toBe(true);
    expect(FRAME_STATE_COMMANDS["frames.state.show"].request.safeParse({ frameId: "s1", stateId: "Empty State" }).success).toBe(false);
    const pin = { frameId: "s1", name: "Wizard step 3", base: "default", open: [{ action: "click", target: anchor }], root };
    expect(FRAME_STATE_COMMANDS["frames.state.pin"].request.safeParse(pin).success).toBe(true);
    expect(FRAME_STATE_COMMANDS["frames.state.pin"].request.safeParse({ ...pin, open: [] }).success).toBe(false);
    for (const c of Object.values(FRAME_STATE_COMMANDS)) expect(c.response).toBe(FrameStatesSchema);
  });
});
