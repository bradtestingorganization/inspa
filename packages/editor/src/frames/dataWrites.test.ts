import { describe, expect, it } from "vitest";
import { checkStateName, clearFrameDirty, editChipText, getFrameDirty, setFrameDirty, setFrameSlow } from "./dataWrites.js";

describe("edited data (DA-7)", () => {
  it("keeps the page's edits per frame; a count of 0 or a page load clears them", () => {
    setFrameDirty("f1", 1, [{ key: "GET api.invoices", body: [1] }]);
    expect(getFrameDirty("f1")).toEqual({ count: 1, files: [{ key: "GET api.invoices", body: [1] }] });
    expect(getFrameDirty("f2").count).toBe(0);
    setFrameDirty("f1", 0, []);
    expect(getFrameDirty("f1").count).toBe(0);
    setFrameDirty("f1", 2, []);
    clearFrameDirty("f1");
    expect(getFrameDirty("f1").count).toBe(0);
  });

  it("words the chip: Edited data with a count, Slow data alone, nothing when neither", () => {
    expect(editChipText({ count: 3, files: [] }, false)).toEqual({ label: "Edited data", count: 3 });
    expect(editChipText({ count: 0, files: [] }, true)).toEqual({ label: "Slow data", count: null });
    expect(editChipText({ count: 0, files: [] }, false)).toBeNull();
    setFrameSlow("f1", true);
    setFrameSlow("f1", false);
  });

  it("checks a state name", () => {
    expect(checkStateName("big-customer", [])).toBeNull();
    expect(checkStateName("  ", [])).toMatch(/name/);
    expect(checkStateName("Big Customer", [])).toMatch(/lower-case/);
    expect(checkStateName("../x", [])).toMatch(/lower-case/);
    expect(checkStateName("empty", [])).toMatch(/already/);
    expect(checkStateName("mine", ["mine"])).toMatch(/already/);
  });
});
