/** The omnibar's model (#1357, ui-revamp §11.1 to §11.3): chips, prefixes, rows and the highlight. */
import { describe, expect, it } from "vitest";
import type { Command } from "../commands.js";
import { ICON_NAMES } from "../icons.js";
import { FIXED_ROWS, levelOf, MAX_FIND, MAX_RECENT, minScore, omnibarList, type OmnibarRow, parseQuery, placeholderFor, PREFIXES, targetChips } from "./omnibar.js";
import { OPTIONS_COUNT, verb, VERBS } from "./verbs.js";

const noop = () => {};
const cmd = (id: string, title: string, extra: Partial<Command> = {}): Command => ({ id, title, run: noop, ...extra });

const COMMANDS: Command[] = [
  cmd("undo", "Undo", { keywords: "back revert" }),
  cmd("viewport-phone", "Phone viewport"),
  cmd("recipe-Tighten", "Recipe: Tighten", { section: "recent", keywords: "saved prompt less padding" }),
  cmd("route-app-/invoices", "Go to /invoices", { section: "find", kind: "screen" }),
  cmd("component-Card", "Open component Card", { section: "find", kind: "component" }),
  cmd("layer-n1", 'th "Customer"', { section: "find", kind: "layer", detail: "InvoiceTable.tsx:14" }),
  cmd("token---card-gap", "--card-gap", { section: "find", kind: "token", detail: "8px" }),
];

const ids = (rows: OmnibarRow[]) => rows.map((r) => r.id);
const sections = (rows: OmnibarRow[]) => rows.map((r) => ("section" in r ? r.section : r.type));

describe("the six verbs", () => {
  it("are Ask, Options, Note, Ticket, Check and Open, clockwise from the top, each with an icon", () => {
    expect(VERBS.map((v) => v.id)).toEqual(["ask", "options", "note", "ticket", "check", "open"]);
    expect(VERBS.map((v) => v.label)).toEqual(["Ask", "Options", "Note", "Ticket", "Check", "Open"]);
    for (const v of VERBS) expect(ICON_NAMES, v.id).toContain(v.icon);
  });

  it("carry the omnibar's keys: Tab asks, Cmd/Ctrl+Enter asks for 3 options", () => {
    expect(verb("ask")).toMatchObject({ title: "Ask the agent", keys: "tab" });
    expect(verb("options").keys).toBe("mod+enter");
    expect(OPTIONS_COUNT).toBe(3);
    expect(verb("ticket").title).toBe("Create a ticket from this selection…");
  });
});

describe("chips", () => {
  it("are the breadcrumb, widest first, and stop at the current level", () => {
    expect(targetChips({ session: "Billing polish" })).toEqual([{ level: "session", label: "Billing polish" }]);
    expect(targetChips({ session: "Billing polish", screen: "/invoices" }).map((c) => c.level)).toEqual(["session", "screen"]);
    const all = targetChips({ session: "Billing polish", screen: "/invoices", element: "<InvoiceTable>", elementDetail: "InvoiceTable.tsx:14" });
    expect(all).toEqual([
      { level: "session", label: "Billing polish" },
      { level: "screen", label: "/invoices" },
      { level: "element", label: "<InvoiceTable>", detail: "InvoiceTable.tsx:14" },
    ]);
    expect(levelOf(all)).toBe("element");
    expect(levelOf(all.slice(0, 2))).toBe("screen");
    expect(levelOf([])).toBe("session");
  });

  it("set the placeholder for the level", () => {
    const all = targetChips({ session: "s", screen: "/invoices", element: "<Card>" });
    expect(placeholderFor(all)).toBe("Describe the change");
    expect(placeholderFor(all.slice(0, 2))).toBe("Describe a change to /invoices");
    expect(placeholderFor(all.slice(0, 1))).toBe("Describe a new screen, or a change to every screen");
    expect(placeholderFor([])).toBe("Describe a new screen, or a change to every screen");
  });
});

describe("prefixes", () => {
  it("> is commands only and @ is components and tokens only; anything else is everything", () => {
    // `#` (#1359) lists the open issues.
    expect(PREFIXES.map((p) => p.prefix)).toEqual([">", "@", "#"]);
    expect(parseQuery("#rows")).toEqual({ mode: "tickets", text: "rows" });
    expect(parseQuery(">undo")).toEqual({ mode: "commands", text: "undo" });
    expect(parseQuery("  > undo ")).toEqual({ mode: "commands", text: "undo" });
    expect(parseQuery("@card")).toEqual({ mode: "system", text: "card" });
    expect(parseQuery("undo > redo")).toEqual({ mode: "all", text: "undo > redo" });
    expect(parseQuery("")).toEqual({ mode: "all", text: "" });
  });
});

describe("rows", () => {
  it("always start with Ask, then Ticket", () => {
    for (const query of ["", "undo", "zzqq", ">", "@card", "make it red"]) {
      expect(ids(omnibarList({ commands: COMMANDS, query }).rows).slice(0, 2)).toEqual(["ask", "ticket"]);
    }
    expect(FIXED_ROWS.map((r) => r.type)).toEqual(["ask", "ticket"]);
  });

  it("with an empty input: recent prompts (newest first, no repeats) and recipes, then the commands; no Find", () => {
    const { rows, active } = omnibarList({ commands: COMMANDS, query: "", recent: ["bolder", "tighter", "bolder", " "] });
    expect(ids(rows)).toEqual(["ask", "ticket", "recent-0", "recent-1", "recipe-Tighten", "undo", "viewport-phone"]);
    expect(sections(rows)).toEqual(["ask", "ticket", "recent", "recent", "recent", "commands", "commands"]);
    expect(rows[2]).toMatchObject({ type: "prompt", text: "bolder" });
    expect(active).toBe(2);
    const many = omnibarList({ commands: [], query: "", recent: Array.from({ length: 9 }, (_, i) => `p${i}`) });
    expect(many.rows.filter((r) => r.type === "prompt")).toHaveLength(MAX_RECENT);
  });

  it("with only the fixed rows, the highlight is Ask", () => {
    expect(omnibarList({ commands: [], query: "" })).toEqual({ rows: [...FIXED_ROWS], active: 0 });
  });

  it("typed: Commands, then Find, each best first", () => {
    const { rows } = omnibarList({ commands: COMMANDS, query: "card" });
    expect(ids(rows)).toEqual(["ask", "ticket", "token---card-gap", "component-Card"]);
    expect(sections(rows).slice(2)).toEqual(["find", "find"]);
    const both = omnibarList({ commands: [...COMMANDS, cmd("card-new", "New card")], query: "card" });
    expect(sections(both.rows).slice(2)).toEqual(["commands", "find", "find"]);
    // A recipe is a command once something is typed.
    expect(sections(omnibarList({ commands: COMMANDS, query: "tighten" }).rows).slice(2)).toEqual(["commands"]);
  });

  it("lists at most MAX_FIND Find rows", () => {
    const layers = Array.from({ length: 40 }, (_, i) => cmd(`layer-${i}`, `row ${i}`, { section: "find", kind: "layer" }));
    expect(omnibarList({ commands: layers, query: "row" }).rows).toHaveLength(FIXED_ROWS.length + MAX_FIND);
  });

  it("> lists commands only; @ lists components and tokens only", () => {
    expect(ids(omnibarList({ commands: COMMANDS, query: ">" }).rows).slice(2)).toEqual(["undo", "viewport-phone", "recipe-Tighten"]);
    expect(ids(omnibarList({ commands: COMMANDS, query: ">card" }).rows)).toEqual(["ask", "ticket"]);
    expect(ids(omnibarList({ commands: COMMANDS, query: "@" }).rows).slice(2)).toEqual(["component-Card", "token---card-gap"]);
    expect(ids(omnibarList({ commands: COMMANDS, query: "@customer" }).rows)).toEqual(["ask", "ticket"]);
    expect(ids(omnibarList({ commands: COMMANDS, query: "customer" }).rows).slice(2)).toEqual(["layer-n1"]);
    // Recent prompts are for an empty input with no prefix.
    expect(omnibarList({ commands: COMMANDS, query: ">", recent: ["bolder"] }).rows.some((r) => r.type === "prompt")).toBe(false);
  });
});

describe("the highlight (it never guesses)", () => {
  const active = (query: string, commands = COMMANDS) => {
    const { rows, active: i } = omnibarList({ commands, query });
    return rows[i]!.id;
  };

  it("is the best matching command or Find result", () => {
    expect(active("undo")).toBe("undo");
    expect(active("phone")).toBe("viewport-phone");
    expect(active("customer")).toBe("layer-n1");
    expect(active("invoices")).toBe("route-app-/invoices");
    // A Find row that matches better than any command takes it, though Commands are listed first.
    const commands = [...COMMANDS, cmd("cards-help", "Help: about the cards layout")];
    const { rows, active: i } = omnibarList({ commands, query: "card" });
    expect(ids(rows).slice(2)).toEqual(["cards-help", "token---card-gap", "component-Card"]);
    expect(rows[i]!.id).toBe("token---card-gap");
    // A tie goes to the command.
    expect(active("x", [cmd("layer-x", "x", { section: "find", kind: "layer" }), cmd("x", "x")])).toBe("x");
  });

  it("is Ask the agent when nothing matches, so Enter asks", () => {
    expect(active("zzqq")).toBe("ask");
    expect(active("make the customer header stand out more")).toBe("ask");
    expect(active(">zzqq")).toBe("ask");
  });

  it("is not taken by letters scattered through a long title", () => {
    const long = [cmd("export", "Export selection as PNG", { keywords: "png image screenshot share download copy picture 2x retina export save" })];
    expect(minScore("make it pop")).toBeGreaterThan(0);
    expect(active("pic it up", long)).toBe("ask");
    expect(active("export", long)).toBe("export");
    expect(active("exp sel", long)).toBe("export");
  });
});
