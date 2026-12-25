// @vitest-environment node
import { describe, expect, it } from "vitest";
import { judgePage } from "./compat/lib/real-world-pages.mjs";

const seen = (over) => ({ status: 200, text: "Dashboard", drawn: true, overlay: "", ...over });

describe("what a real app's page shows", () => {
  it("is fine with words, or with only something drawn", () => {
    expect(judgePage(seen())).toBeNull();
    expect(judgePage(seen({ text: " " }))).toBeNull();
    expect(judgePage(seen({ status: null }))).toBeNull();
  });
  it("is not fine when blank, an error, a bad answer or never opened", () => {
    expect(judgePage(seen({ text: "\n", drawn: false }))).toBe("blank");
    expect(judgePage(seen({ status: 500 }))).toBe("HTTP 500");
    expect(judgePage(seen({ overlay: "TypeError: x is undefined" }))).toBe("shows an error: TypeError: x is undefined");
    expect(judgePage({ failed: "Timeout 1000ms exceeded." })).toBe("Timeout 1000ms exceeded.");
  });
});
