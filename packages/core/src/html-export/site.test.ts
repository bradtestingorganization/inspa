/** What an HTML/CSS project ships (#301), on the real template (templates/html-css). */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isIncludeRuntime, isPage, parseAttributes, relativizeCss, relativizeHtml, relativizeRef, resolveRef } from "./site.js";

const TEMPLATE = fileURLToPath(new URL("../../../../templates/html-css", import.meta.url));

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-site-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("helpers", () => {
  it("tells pages from partials and finds the include runtime", () => {
    expect(isPage("<!doctype html>\n<html lang=en>")).toBe(true);
    expect(isPage('<a class="button">x</a>')).toBe(false);
    expect(isIncludeRuntime(readFileSync(path.join(TEMPLATE, "scripts", "include.js"), "utf8"))).toBe(true);
    expect(isIncludeRuntime("console.log('html-include')")).toBe(false);
  });

  it("parses attributes as the HTML parser does", () => {
    const a = parseAttributes(` src="a.html" DATA-Title='x &amp; y' data-n=3 hidden data-e="&#65;&#x42;"`);
    expect(Object.fromEntries(a)).toEqual({ src: "a.html", "data-title": "x & y", "data-n": "3", hidden: "", "data-e": "AB" });
  });

  it("resolves and relativizes references", () => {
    expect(resolveRef("blog/post.html", "../a.html?x#y")).toBe("a.html");
    expect(resolveRef("index.html", "/styles/a.css")).toBe("styles/a.css");
    expect(resolveRef("index.html", "https://x.y/a")).toBeNull();
    expect(resolveRef("index.html", "../a")).toBeNull();
    expect(relativizeRef("index.html", "/styles/a.css")).toBe("styles/a.css");
    expect(relativizeRef("a/b/c.html", "/styles/a.css#x")).toBe("../../styles/a.css#x");
    expect(relativizeRef("styles/a.css", "/styles/a.css")).toBe("a.css");
    expect(relativizeRef("index.html", "/")).toBe("index.html");
    expect(relativizeRef("index.html", "styles/a.css")).toBe("styles/a.css");
    expect(relativizeRef("index.html", "//cdn/x")).toBe("//cdn/x");
    expect(relativizeCss("a{b:url( '/assets/x.png' )}", "styles/a.css")).toBe("a{b:url('../assets/x.png')}");
    expect(relativizeHtml(`<a href='/x.html' data-href="/y">`, "index.html")).toBe(`<a href='x.html' data-href="/y">`);
  });
});
