import { describe, expect, it } from "vitest";
import { asModule, drawing, withoutFonts } from "./library-next.js";

describe("a Next.js app's parts without Next.js", () => {
  it("gives each Google font a stand-in under the name the file uses", () => {
    const code = withoutFonts(`import { Geist, Geist_Mono as Mono } from "next/font/google";\nconst a = Geist({});`);
    expect(code).toContain("const Geist = ()");
    expect(code).toContain("const Mono = ()");
    expect(code).not.toContain("next/font/google");
  });

  it("makes a module of a file written the older way, and leaves the others", () => {
    expect(asModule("const a = 1;\nmodule.exports = a;")).toMatch(/export default module\.exports;$/);
    const own = "import a from './a';\nmodule.exports = a;";
    expect(asModule(own)).toBe(own);
    expect(asModule("const a = 1;")).toBe("const a = 1;");
  });

  it("makes a part of a drawing, without what it could run", () => {
    const code = drawing(`<?xml version="1.0"?><svg xmlns="x" viewBox="0 0 2 2" stroke-width='1' onload="go()"><path d="M0 0"/></svg>`);
    expect(code).toContain('{"viewBox":"0 0 2 2","strokeWidth":"1"}');
    expect(code).toContain('<path d=\\"M0 0\\"/>');
    expect(code).not.toContain("go()");
  });
});
