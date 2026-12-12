// The FakeAgent's edit on a plain HTML file (an HTML take, DX-14 #1601): HTML attributes, never JSX.
import { describe, expect, it } from "vitest";
import { applyFakeHtmlEdit, fakeEditFor } from "./fake.js";

const HEADER = `<!-- @component SiteHeader -->\n<header class="site-header">\n  <a class="brand" href="index.html">{{brand}}</a>\n</header>\n`;

describe("applyFakeHtmlEdit", () => {
  it("marks the first tag from the line with an HTML style attribute", () => {
    const out = applyFakeHtmlEdit(HEADER, { line: 2 }, 1);
    expect(out.tag).toBe("header");
    expect(out.source).toContain(
      `<header data-inspa-edit="b" class="site-header" style="background-color: ${fakeEditFor(1).backgroundColor}">`,
    );
    expect(out.source).not.toContain("{{ ");
    // Everything else is untouched, placeholders included.
    expect(out.source).toContain(
      `<a class="brand" href="index.html">{{brand}}</a>`,
    );
  });

  it("skips a comment on the line and keeps the element's own declarations", () => {
    const out = applyFakeHtmlEdit(
      `<!-- x --><nav style="gap: var(--space-2)">x</nav>`,
      { line: 1 },
      0,
    );
    expect(out.tag).toBe("nav");
    expect(out.source).toBe(
      `<!-- x --><nav data-inspa-edit="a" style="gap: var(--space-2); background-color: ${fakeEditFor(0).backgroundColor}">x</nav>`,
    );
  });

  it("replaces an earlier fake edit instead of stacking it, and sets design styles as CSS", () => {
    const once = applyFakeHtmlEdit(HEADER, { line: 2 }, 0);
    const twice = applyFakeHtmlEdit(once.source, { line: 2 }, 2);
    expect(twice.source.match(/data-inspa-edit/g)).toHaveLength(1);
    expect(twice.source).toContain(`data-inspa-edit="c"`);
    expect(twice.source).not.toContain("--inspa-fake-a");
    const styled = applyFakeHtmlEdit(HEADER, { line: 2 }, 0, [
      ["paddingLeft", "var(--space-5)"],
    ]);
    expect(styled.source).toContain(`style="padding-left: var(--space-5)"`);
  });
});
