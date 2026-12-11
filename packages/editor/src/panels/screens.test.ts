// The Screens panel's rows (#546, master doc › E08 Panels, PN-3): every screen in flow order (the flows' steps, then
// the links found in the code), then the drafts; the route, or a problem in danger, on the right; the All, States, Drafts
// and Problems filters with their counts; and "Find a screen" with its hits marked.
import { describe, expect, it } from "vitest";
import type { Arrow, Frame } from "../doc.js";
import { flowLinks } from "../flow/flows.js";
import { filterCounts, groupLabel, markSegments, noRowsText, SCREEN_FILTERS, screenOrder, screenRowItems, screenRows, visibleRows } from "./screens.js";

describe("a Screens row's menu (E12 SF-3)", () => {
  it("has the row's verbs with the row's keys, and leaves out what has no handler", () => {
    const run = () => {};
    const items = screenRowItems({ go: run, focus: run, toggleSelect: run, inSelection: false });
    expect(items.map((i) => [i.label, i.keys])).toEqual([
      ["Go to", "↵"],
      ["Focus", "F"],
      ["Add to selection", "⇧ Click"],
    ]);
    expect(
      screenRowItems({ toggleSelect: run, inSelection: true })
        .filter((i) => i.run)
        .map((i) => i.label),
    ).toEqual(["Remove from selection"]);
  });
});

const frame = (id: string, extra: Partial<Frame> = {}): Frame => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  route: `/${id}`,
  x: 0,
  y: 0,
  w: 100,
  h: 80,
  src: null,
  ...extra,
});
const ids = (fs: readonly Frame[]) => fs.map((f) => f.id);

describe("flow order", () => {
  it("follows the arrows from where each chain starts, whatever order the doc lists the frames in", () => {
    const frames = [frame("customers"), frame("invoices"), frame("dashboard"), frame("settings")];
    const arrows: Arrow[] = [
      { from: "invoices", to: "customers" },
      { from: "dashboard", to: "invoices" },
    ];
    expect(ids(screenOrder(frames, arrows).screens)).toEqual(["dashboard", "invoices", "customers", "settings"]);
  });

  it("walks a branch depth first in arrow order, keeps a loop's screens once, and puts screens on no arrow last", () => {
    const frames = ["a", "b", "c", "d", "e", "lone"].map((id) => frame(id));
    const arrows: Arrow[] = [
      { from: "a", to: "b" },
      { from: "a", to: "d" },
      { from: "b", to: "c" },
      { from: "c", to: "a" },
      { from: "e", to: "e" },
    ];
    // a → b → c loops back to a: no chain starts there, so it is walked from its first arrow.
    expect(ids(screenOrder(frames, arrows).screens)).toEqual(["a", "b", "c", "d", "e", "lone"]);
  });

  it("a flow's steps lead, ahead of nav links found in the code that join every screen (#911)", () => {
    // Listed out of order, as Ledgerly's layout can be; the nav reaches every screen from every other one.
    const frames = [frame("invoices"), frame("dashboard"), frame("customers")];
    const nav: Arrow[] = frames.flatMap((a) => frames.filter((b) => b !== a).map((b) => ({ from: a.id, to: b.id, kind: "link" as const })));
    // The nav alone has no start: the doc's first frame leads.
    expect(ids(screenOrder(frames, nav).screens)).toEqual(["invoices", "dashboard", "customers"]);
    const steps = flowLinks([{ id: "f", name: "Get paid", steps: ["dashboard", "invoices", "customers"] }]);
    expect(ids(screenOrder(frames, [...steps, ...nav]).screens)).toEqual(["dashboard", "invoices", "customers"]);
  });

  it("drafts come after every screen, in the doc's order, even on an arrow", () => {
    const frames = [frame("idea", { draft: true, route: "" }), frame("home"), frame("later", { draft: true, route: "" })];
    const { screens, drafts } = screenOrder(frames, [{ from: "home", to: "idea" }]);
    expect(ids(screens)).toEqual(["home"]);
    expect(ids(drafts)).toEqual(["idea", "later"]);
  });
});

describe("rows", () => {
  const frames = [frame("dashboard", { route: "/" }), frame("invoices"), frame("settings", { crashed: true }), frame("idea", { draft: true, route: "" })];
  const rows = screenRows(frames, []);

  it("say the route, 'draft', or the problem in danger", () => {
    expect(rows.map((r) => [r.frame.id, r.group, r.detail, r.problem])).toEqual([
      ["dashboard", "screens", "/", false],
      ["invoices", "screens", "/invoices", false],
      ["settings", "screens", "won't load", true],
      ["idea", "drafts", "draft", false],
    ]);
  });

  it("Simple shows no routes", () => {
    expect(screenRows(frames, [], true).map((r) => r.detail)).toEqual(["", "", "won't load", "draft"]);
  });

  it("filter: exactly V3-06's All, Changed, Drafts and Problems, with their counts", () => {
    expect(SCREEN_FILTERS.map((f) => f.label)).toEqual(["All", "Changed", "Drafts", "Problems"]);
    expect(ids(visibleRows(rows, "all", "").map((r) => r.frame))).toEqual(["dashboard", "invoices", "settings", "idea"]);
    expect(visibleRows(rows, "changed", "")).toEqual([]);
    expect(ids(visibleRows(rows, "drafts", "").map((r) => r.frame))).toEqual(["idea"]);
    expect(ids(visibleRows(rows, "problems", "").map((r) => r.frame))).toEqual(["settings"]);
    expect(filterCounts(rows)).toEqual({ all: 4, changed: 0, drafts: 1, problems: 1 });
    const changed = screenRows(frames, [], false, (id) => (id === "invoices" ? { states: 0, explore: false, changed: true } : null));
    expect(ids(visibleRows(changed, "changed", "").map((r) => r.frame))).toEqual(["invoices"]);
    expect(filterCounts(changed).changed).toBe(1);
  });

  it("the groups read \"In flow order · n\" and \"Drafts · n\" (Simple says pages)", () => {
    expect(groupLabel("screens", 6)).toBe("In flow order · 6");
    expect(groupLabel("drafts", 1)).toBe("Drafts · 1");
    expect(groupLabel("screens", 3, true)).toBe("All pages · 3");
  });

  it("Drafts lists explore drafts too, the kind a rejected option is (RN-8), and drops one once it is made real", () => {
    const all = [...frames, frame("explore:plans-a", { route: "inspa/drafts/plans-a/A.tsx" })];
    let explore = new Set(["explore:plans-a"]);
    const facts = (id: string) => ({ states: 0, explore: explore.has(id) });
    const withExplore = screenRows(all, [], false, facts);
    expect(ids(visibleRows(withExplore, "drafts", "").map((r) => r.frame))).toEqual(["explore:plans-a", "idea"]);
    expect(filterCounts(withExplore)).toMatchObject({ drafts: 2 });
    // Make it real turns it into a draft frame on a route: its facts no longer say explore.
    explore = new Set();
    expect(ids(visibleRows(screenRows(all, [], false, facts), "drafts", "").map((r) => r.frame))).toEqual(["idea"]);
  });

  it("search finds the name or the route, any case, and combines with the filter", () => {
    expect(ids(visibleRows(rows, "all", "  INV ").map((r) => r.frame))).toEqual(["invoices"]);
    expect(ids(visibleRows(rows, "all", "/invo").map((r) => r.frame))).toEqual(["invoices"]);
    expect(ids(visibleRows(rows, "drafts", "inv").map((r) => r.frame))).toEqual([]);
    expect(visibleRows(rows, "all", "zzz")).toEqual([]);
  });
});

describe("search marks", () => {
  it("cuts the text round every hit, keeping its case", () => {
    expect(markSegments("Invoice detail", "in")).toEqual([
      { text: "In", hit: true },
      { text: "voice detail", hit: false },
    ]);
    expect(markSegments("Invoices", "voice")).toEqual([
      { text: "In", hit: false },
      { text: "voice", hit: true },
      { text: "s", hit: false },
    ]);
    expect(markSegments("aXaXa", "x")).toEqual([
      { text: "a", hit: false },
      { text: "X", hit: true },
      { text: "a", hit: false },
      { text: "X", hit: true },
      { text: "a", hit: false },
    ]);
    expect(markSegments("Invoices", "")).toEqual([{ text: "Invoices", hit: false }]);
    expect(markSegments("", "x")).toEqual([]);
  });

  it("the state when nothing is listed says why", () => {
    expect(noRowsText("all", "").title).toBe("No screens yet");
    expect(noRowsText("all", "", true).title).toBe("No pages yet");
    expect(noRowsText("all", " zz ").title).toBe("No screens match “zz”");
    expect(noRowsText("problems", "").title).toBe("No problems");
    expect(noRowsText("drafts", "").title).toBe("No drafts");
  });
});
