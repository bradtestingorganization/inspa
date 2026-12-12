// DX-12 (#1598): Screens › Explore lists earlier sessions' explore sets under "Earlier explorations", each with Bring back.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { EarlierExplorations, earlierDetail, earlierExplorationsStore, setEarlierExplorations } from "./EarlierExplorations.js";

const sets = [
  { key: "s2/plans", name: "plans", count: 3, at: "2026-12-10T09:00:02Z", asked: "Plan picker" },
  { key: "s1/hero", name: "hero", count: 1, at: "2026-12-01T09:00:00Z" },
];

afterEach(() => setEarlierExplorations([]));

describe("Earlier explorations (DX-12)", () => {
  it("draws nothing when there are none", () => {
    expect(renderToStaticMarkup(createElement(EarlierExplorations, { bringBack: () => {} }))).toBe("");
  });

  it("lists each set, newest first as given, with its count and a Bring back button", () => {
    setEarlierExplorations(sets);
    expect(earlierExplorationsStore.getState().sets).toEqual(sets);
    const html = renderToStaticMarkup(createElement(EarlierExplorations, { bringBack: () => {}, sets }));
    expect(html).toContain(">Earlier explorations</span>");
    expect(html.indexOf('data-key="s2/plans"')).toBeLessThan(html.indexOf('data-key="s1/hero"'));
    expect(html).toContain('aria-label="Bring back plans"');
    expect(html).not.toContain("aria-disabled");
    // No session or git words (Terms).
    expect(html).not.toMatch(/session|branch|commit/i);
  });

  it("search narrows the sets by name or ask; without the host's command the button is disabled", () => {
    const html = renderToStaticMarkup(createElement(EarlierExplorations, { query: "picker", sets }));
    expect(html).toContain('data-key="s2/plans"');
    expect(html).not.toContain('data-key="s1/hero"');
    expect(html).toContain('aria-disabled="true"');
  });

  it("says how many drafts and when", () => {
    expect(earlierDetail({ count: 1, at: "not a date" })).toBe("1 draft");
    expect(earlierDetail({ count: 3, at: "2026-12-10T09:00:02Z" })).toMatch(/^3 drafts · /);
  });
});
