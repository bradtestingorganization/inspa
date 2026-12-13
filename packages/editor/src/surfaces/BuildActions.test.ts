// #1728 (E12 SF-6): the Build broken banner's Fix it puts the error into the composer, so it shows only while a
// composer is mounted to take it. A viewer has no composer: Show stays (it only opens the error), Fix it is left out.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { onComposerAttach } from "../composer/attach.js";
import type { BuildFact } from "../frames/facts.js";
import { BuildActions } from "./Surfaces.js";

const broken: BuildFact = { ok: false, message: "SyntaxError: Unexpected token", source: { file: "src/App.tsx", line: 60 } };
const render = (depth: "draft" | "repo") => renderToStaticMarkup(createElement(BuildActions, { build: broken, depth }));

let off: (() => void) | null = null;
afterEach(() => {
  off?.();
  off = null;
});

describe("Build broken banner's buttons (SF-6)", () => {
  it("offers Show and Fix it while a composer is mounted", () => {
    off = onComposerAttach(() => {});
    const html = render("repo");
    expect(html).toContain('data-testid="editor-build-show"');
    expect(html).toContain('data-testid="editor-build-fix"');
  });

  it("leaves Fix it out with no composer (a viewer); Show stays", () => {
    const html = render("repo");
    expect(html).toContain('data-testid="editor-build-show"');
    expect(html).not.toContain("editor-build-fix");
    expect(html).not.toContain("Fix it");
  });

  it("in Simple (a draft file) Fix it is the only button, and with no composer there is none", () => {
    off = onComposerAttach(() => {});
    expect(render("draft")).toContain('data-testid="editor-build-fix"');
    expect(render("draft")).not.toContain("editor-build-show");
    off();
    off = null;
    expect(render("draft")).toBe("");
  });
});
