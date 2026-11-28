import { beforeEach, describe, expect, it } from "vitest";
import { migrateLegacyStorage } from "./legacy-storage.js";

describe("migrateLegacyStorage (#1641)", () => {
  beforeEach(() => localStorage.clear());

  it("moves old product-name keys to the new name, keeps a newer value, and leaves other keys", () => {
    localStorage.setItem("inplace:breakpoints", "[1]");
    localStorage.setItem("inplace.canvas.outline", "{}");
    localStorage.setItem("inplace:grid", "old");
    localStorage.setItem("inspa:grid", "new");
    localStorage.setItem("inplacement", "not ours");
    localStorage.setItem("other", "x");
    expect(migrateLegacyStorage(localStorage).sort()).toEqual(["inplace.canvas.outline", "inplace:breakpoints", "inplace:grid"]);
    expect(localStorage.getItem("inspa:breakpoints")).toBe("[1]");
    expect(localStorage.getItem("inspa.canvas.outline")).toBe("{}");
    expect(localStorage.getItem("inspa:grid")).toBe("new");
    expect(localStorage.getItem("inplace:grid")).toBeNull();
    expect(localStorage.getItem("inplacement")).toBe("not ours");
    expect(localStorage.getItem("other")).toBe("x");
    expect(migrateLegacyStorage(localStorage)).toEqual([]);
  });

  it("moves Inseam-era keys too (#1797), and the newer name wins over Inplace's", () => { // inspa-rename: keep
    localStorage.setItem("inseam:breakpoints", "[2]"); // inspa-rename: keep
    localStorage.setItem("inplace:breakpoints", "[1]");
    localStorage.setItem("inseam.canvas.outline", "{}"); // inspa-rename: keep
    localStorage.setItem("inseams", "not ours"); // inspa-rename: keep
    expect(migrateLegacyStorage(localStorage).sort()).toEqual(["inplace:breakpoints", "inseam.canvas.outline", "inseam:breakpoints"]); // inspa-rename: keep
    expect(localStorage.getItem("inspa:breakpoints")).toBe("[2]");
    expect(localStorage.getItem("inspa.canvas.outline")).toBe("{}");
    expect(localStorage.getItem("inseam:breakpoints")).toBeNull(); // inspa-rename: keep
    expect(localStorage.getItem("inseams")).toBe("not ours"); // inspa-rename: keep
  });

  it("is a no-op without storage", () => {
    expect(migrateLegacyStorage(undefined)).toEqual([]);
  });
});
