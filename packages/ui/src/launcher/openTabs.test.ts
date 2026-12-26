import { expect, it } from "vitest";
import { NO_TABS, tabOn, tabsReducer, tabTitle, tabUrl, type Tabs, type TabsAction } from "./openTabs.js";

const open = (id: string, slug: string | null = id, root = "/work/shop"): TabsAction => ({
  do: "open",
  tab: { id, root, url: `http://127.0.0.1:4555/?tab=${id}`, project: "Shop", slug, name: null },
});
const after = (...actions: TabsAction[]): Tabs => actions.reduce(tabsReducer, NO_TABS);
const ids = (s: Tabs) => [s.tabs.map((t) => t.id).join(""), s.active];

it("opens a tab at the end and in front, and steps around with Home among them", () => {
  const s = after(open("a"), open("b"));
  expect(ids(s)).toEqual(["ab", "b"]);
  expect(tabsReducer(s, { do: "step", by: 1 }).active).toBeNull();
  expect(tabsReducer(after(open("a"), open("b"), { do: "show", id: null }), { do: "step", by: -1 }).active).toBe("b");
  expect(tabsReducer(s, { do: "show", id: "gone" })).toBe(s);
});

it("closing the one in front shows the one that takes its place, else the one before it, else Home", () => {
  const s = after(open("a"), open("b"), open("c"), { do: "show", id: "b" });
  expect(ids(tabsReducer(s, { do: "close", ids: ["b"] }))).toEqual(["ac", "c"]);
  expect(ids(tabsReducer(s, { do: "close", ids: ["b", "c"] }))).toEqual(["a", "a"]);
  expect(ids(tabsReducer(s, { do: "close", ids: ["a"] }))).toEqual(["bc", "b"]);
  expect(ids(tabsReducer(s, { do: "close", ids: ["a", "b", "c"] }))).toEqual(["", null]);
});

it("says an agent finished only in a tab that is not in front, until it is looked at", () => {
  const about = (id: string, working: boolean): TabsAction => ({ do: "about", id, about: { project: "Shop", slug: "x", name: "X", working } });
  const s = after(open("a"), open("b"), about("a", true), about("b", true), about("a", false), about("b", false));
  expect(s.tabs.map((t) => t.news)).toEqual([true, false]);
  expect(tabsReducer(s, { do: "show", id: "a" }).tabs[0]!.news).toBe(false);
});

it("finds the tab of a design, the one in front first, and names a tab by its design", () => {
  const s = after(open("a", "one"), open("b", "original"), open("c", "one", "/work/other"));
  expect(tabOn(s, "/work/shop", "one")?.id).toBe("a");
  expect(tabOn(s, "/work/shop", undefined)?.id).toBe("a");
  expect(tabOn(s, "/work/shop", "two")).toBeUndefined();
  expect(tabTitle({ project: "Shop", slug: "one", name: "Calmer" })).toBe("Calmer");
  expect(tabTitle({ project: "Shop", slug: "original", name: "Original app" })).toBe("Shop");
  expect(tabUrl("http://127.0.0.1:4555/?page=%2Fa", "t")).toBe("http://127.0.0.1:4555/?page=%2Fa&tab=t");
});
