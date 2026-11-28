// @vitest-environment jsdom
/**
 * What the browser's HTML parser (DOMParser: the spec's tree builder) makes of a page with the client
 * tag appended (#1631): exactly one real `<script src=/@inspa/client>` element, and once that is
 * removed, the same DOM as the page without it. The pages include QA's repros that put a tag found
 * by tokenizing inside a comment, a script, a template or CDATA.
 */
import { describe, expect, it } from "vitest";
import { CLIENT_URL } from "../src/index.js";
import { injectIntoDocument } from "../src/ssr-html.js";
import { HEAD, PAGES, REST, TAG } from "./ssr-html-pages.js";

/** The page's DOM as the HTML parser builds it, with the injected tag taken out; and how many real client scripts it had. */
function parse(html: string): { dom: string; clients: number } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const clients = doc.querySelectorAll(`script[src="${CLIENT_URL}"]`);
  clients.forEach((el) => el.remove());
  return { dom: `${doc.compatMode}|${doc.documentElement.outerHTML}`, clients: clients.length };
}


describe("what the browser's parser makes of it", () => {
  it("one real client script, and otherwise the page's own DOM, for every page", () => {
    for (const [name, html] of Object.entries(PAGES)) {
      const before = parse(html);
      const after = parse(injectIntoDocument(html, TAG));
      expect([name, after.clients]).toEqual([name, 1]);
      expect([name, after.dom]).toEqual([name, before.dom]);
    }
  });

  it("the app's own <html> and <head> attributes and its inline scripts are untouched", () => {
    const doc = new DOMParser().parseFromString(injectIntoDocument(HEAD + REST, TAG), "text/html");
    expect(doc.documentElement.getAttribute("lang")).toBe("en");
    expect(doc.head.getAttribute("data-inspa-src")).toBe("app/root.tsx:8:7");
    expect(doc.compatMode).toBe("CSS1Compat");
    // At the end of <body>: the one place React's hydration of `document` leaves alone.
    expect(doc.body.lastElementChild?.getAttribute("src")).toBe(CLIENT_URL);
    const script = new DOMParser().parseFromString(injectIntoDocument(PAGES["script double-escape"]!, TAG), "text/html").querySelector("script:not([src])");
    expect(script?.textContent).toContain("var s = '</head>';");
  });
});
