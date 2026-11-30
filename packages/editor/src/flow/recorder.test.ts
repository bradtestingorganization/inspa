import { describe, expect, it } from "vitest";
import { frameForUrl, pathOf, recordedFlowId, recordNavigation } from "./recorder.js";

const frames = [
  { id: "dash", route: "/" },
  { id: "inv", route: "/invoices" },
  { id: "new", route: "/invoices/new" },
  { id: "det", route: "/invoices/:id" },
  { id: "pin", route: "/invoices/:id", stateOf: "det" },
  { id: "d1", route: "", draft: true },
];

describe("recording a flow in Interact (FR-14)", () => {
  it("reads the path of an absolute URL or a path", () => {
    expect(pathOf("http://127.0.0.1:5173/invoices/INV-1044?tab=a#x")).toBe("/invoices/INV-1044");
    expect(pathOf("/customers")).toBe("/customers");
  });

  it("finds the screen a URL is: static routes beat parameters; states and drafts are never steps", () => {
    expect(frameForUrl(frames, "http://x/invoices/new")).toBe("new");
    expect(frameForUrl(frames, "http://x/invoices/INV-1044")).toBe("det");
    expect(frameForUrl(frames, "http://x/")).toBe("dash");
    expect(frameForUrl(frames, "http://x/settings")).toBeNull();
  });

  it("starts with the frame the walk began in, then each screen arrived at, a repeat kept once", () => {
    let steps = recordNavigation([], frames, "inv", "http://x/invoices/INV-1044");
    expect(steps).toEqual(["inv", "det"]);
    steps = recordNavigation(steps, frames, "inv", "http://x/invoices/INV-1050");
    expect(steps).toEqual(["inv", "det"]);
    steps = recordNavigation(steps, frames, "inv", "http://x/");
    expect(steps).toEqual(["inv", "det", "dash"]);
    // A screen no frame shows adds nothing.
    expect(recordNavigation(steps, frames, "inv", "http://x/settings")).toEqual(steps);
  });

  it("a frame that only loads at its own screen adds nothing, even mid-walk; a load somewhere else still counts", () => {
    expect(recordNavigation([], frames, "inv", "http://x/invoices", true)).toEqual([]);
    expect(recordNavigation(["dash", "inv"], frames, "det", "http://x/invoices/INV-1", true)).toEqual(["dash", "inv"]);
    expect(recordNavigation(["dash"], frames, "dash", "http://x/invoices", true)).toEqual(["dash", "inv"]);
  });

  it("a first navigation within the same screen, or from a state, starts at the screen arrived at", () => {
    expect(recordNavigation([], frames, "det", "http://x/invoices/INV-2")).toEqual(["det"]);
    expect(recordNavigation([], frames, "pin", "http://x/invoices")).toEqual(["inv"]);
  });

  it("names a recorded flow's id from its name, numbered when taken", () => {
    expect(recordedFlowId("Get paid!", [])).toBe("get-paid");
    expect(recordedFlowId("Get paid", [{ id: "get-paid" }])).toBe("get-paid-2");
    expect(recordedFlowId("  ", [])).toBe("flow");
  });
});
