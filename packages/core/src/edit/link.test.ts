import { describe, expect, it } from "vitest";
import { linkJsxElement, validLinkHref } from "./link.js";

const code = [
  `import { Link } from "react-router-dom";`,
  `export default function P() {`,
  `  return (`,
  `    <main>`,
  `      <a href="/old">Old</a>`,
  `      <Link to="/x">X</Link>`,
  `      <button className="b">Go</button>`,
  `    </main>`,
  `  );`,
  `}`,
].join("\n");

describe("linkJsxElement (#437)", () => {
  it("sets href on an <a>", () => {
    const r = linkJsxElement(code, "P.tsx", 5, 7, "/__inspa/proto/other");
    expect(r.how).toBe("href");
    expect(r.code).toContain(`<a href="/__inspa/proto/other">Old</a>`);
  });
  it("sets to on a router Link", () => {
    const r = linkJsxElement(code, "P.tsx", 6, 7, "/__inspa/proto/other");
    expect(r.how).toBe("to");
    expect(r.code).toContain(`<Link to="/__inspa/proto/other">X</Link>`);
  });
  it("wraps anything else in <a href>", () => {
    const r = linkJsxElement(code, "P.tsx", 7, 7, "/__inspa/proto/other");
    expect(r.how).toBe("wrapped");
    expect(r.code).toContain(`      <a href="/__inspa/proto/other"><button className="b">Go</button></a>\n`);
  });
  it("refuses bad hrefs and missing elements", () => {
    expect(validLinkHref("javascript:alert(1)")).toBe(false);
    expect(validLinkHref("//evil.com")).toBe(false);
    expect(() => linkJsxElement(code, "P.tsx", 7, 7, `/x" onClick="y`)).toThrow();
    expect(() => linkJsxElement(code, "P.tsx", 1, 3, "/x")).toThrow();
  });
});
