/** Source stamps for plain HTML pages and partials (the HTML/CSS workflow). */
import { describe, expect, it } from "vitest";
import { htmlComponentName, stampHtml } from "./html-stamp.js";

describe("stampHtml", () => {
  it("stamps each element with the line and column of its own <, and leaves the frame alone", () => {
    const html = `<!doctype html>\n<html>\n<head><title>a <b> c</title><style>p > b { color: red }</style></head>\n<body>\n  <main class="x">\n    <p>Hi <b>there</b></p>\n  </main>\n</body>\n</html>\n`;
    const { code, count } = stampHtml(html, "index.html");
    expect(count).toBe(3);
    expect(code).toContain(`<main data-inspa-src="index.html:5:3" data-inspa-component="Index" class="x">`);
    expect(code).toContain(`<p data-inspa-src="index.html:6:5"`);
    expect(code).toContain(`<b data-inspa-src="index.html:6:11"`);
    expect(code).toContain("<title>a <b> c</title>");
    expect(code).toContain("<style>p > b { color: red }</style>");
    expect(code).toMatch(/<html>\n<head>/);
  });

  it("skips comments, scripts and closing tags, and keeps attributes with > in quotes whole", () => {
    const html = `<!-- <div> -->\r\n<script>if (a < b) document.write("<div>")</script>\r\n<a href="x" title="1 > 0">go</a><br/>`;
    const { code, count } = stampHtml(html, "pages/about.html");
    expect(count).toBe(2);
    expect(code).toContain(`<a data-inspa-src="pages/about.html:3:1" data-inspa-component="About" href="x" title="1 > 0">go</a>`);
    expect(code).toContain(`<br data-inspa-src="pages/about.html:3:33" data-inspa-component="About"/>`);
    expect(code).toContain(`document.write("<div>")`);
  });

  it("leaves an element that already has a stamp, and names partials as components", () => {
    expect(stampHtml(`<i data-inspa-src="x:1:1"></i>`, "a.html").count).toBe(0);
    expect(htmlComponentName("components/site-header.html")).toBe("SiteHeader");
    expect(htmlComponentName("components/404.html")).toBe("Page404");
  });
});
