import { beforeEach, describe, expect, it } from "vitest";
import { markNoteSeen, noteSeen, resetNoteMemory, sectionNoteText } from "./sectionNoteModel.js";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe("C07's shared-section note (#1413)", () => {
  beforeEach(() => resetNoteMemory());

  it("reads C07's words with the section's page count", () => {
    expect(sectionNoteText({ name: "site-header", pages: ["index.html", "pricing.html"] })).toBe(
      "<site-header> is a shared section. Edit it once, it changes on all 2 pages.",
    );
    expect(sectionNoteText({ name: "promo", pages: ["index.html"] })).toBe("<promo> is a shared section. Edit it once, it changes on its 1 page.");
  });

  it("shows once per project, remembered in storage across windows", () => {
    const store = memory();
    expect(noteSeen("site", store)).toBe(false);
    markNoteSeen("site", store);
    expect(noteSeen("site", store)).toBe(true);
    resetNoteMemory(); // a reload: only storage remembers
    expect(noteSeen("site", store)).toBe(true);
    expect(noteSeen("other", store)).toBe(false);
  });

  it("with storage blocked, shows once per window", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(noteSeen("site", blocked)).toBe(false);
    markNoteSeen("site", blocked);
    expect(noteSeen("site", blocked)).toBe(true);
  });
});
