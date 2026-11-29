import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { EXPLORE_CHIP, EXPLORE_LABEL, EXPLORE_TITLE, ExploreBadge, isExplore } from "./ExploreBadge.js";
import { createFramesStore, FramesProvider, type FrameFacts, type FrameKind } from "./facts.js";

const frame: Frame = { id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null };
const facts = (kind: FrameKind): FrameFacts => ({ states: [], current: null, viewport: 1280, theme: "system", status: { kind: "live" }, kind });

const render = (frames: Record<string, FrameFacts>) =>
  renderToStaticMarkup(createElement(FramesProvider, { value: { store: createFramesStore({ frames }) } }, createElement(ExploreBadge, { frame })));

describe("Explore badge (FR-19)", () => {
  it("labels an explore draft with the kit's dashed Explore chip", () => {
    const html = render({ s1: facts("explore") });
    expect(html).toContain('class="v-chip v-chip--explore"');
    expect(html).toContain(`>${EXPLORE_LABEL}</span>`);
    expect(html).toContain(`title="${EXPLORE_TITLE}"`);
    // A label, not a target: Make it real is the frame menu's.
    expect(html.startsWith("<span")).toBe(true);
  });

  it("draws nothing on a route, draft or pinned frame, or one the host has said nothing about", () => {
    for (const kind of ["route", "draft", "pinned"] as const) expect(render({ s1: facts(kind) })).toBe("");
    expect(render({})).toBe("");
    expect(isExplore(null)).toBe(false);
  });

  it("uses no code or git words", () => {
    expect(`${EXPLORE_LABEL} ${EXPLORE_TITLE}`).not.toMatch(/\b(git|branch|commit|ref|refs|repo|code)\b/i);
  });

  it("sits after the name, before the state chip, and hides with the other chips on a narrow frame", () => {
    expect(EXPLORE_CHIP.order).toBeLessThan(10);
    expect(EXPLORE_CHIP.kind).toBe("other");
  });
});
