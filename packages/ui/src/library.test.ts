import { describe, expect, it } from "vitest";
import { libraryUrl } from "./library.js";

describe("library discovery and renders (#338)", () => {
  it("builds the single-render URL on the app's origin", () => {
    const u = new URL(
      libraryUrl("http://localhost:5173/billing?x=1", { name: "Button", file: "src/components/Button.tsx" }, { variant: "secondary" }, "hover")!,
    );
    expect(u.origin + u.pathname).toBe("http://localhost:5173/__inspa/component");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      name: "Button",
      file: "src/components/Button.tsx",
      single: "1",
      props: '{"variant":"secondary"}',
      state: "hover",
    });
    expect(libraryUrl(null, { name: "B", file: "b.tsx" }, {}, null)).toBeNull();
    expect(libraryUrl("nope", { name: "B", file: "b.tsx" }, {}, null)).toBeNull();
  });
});
