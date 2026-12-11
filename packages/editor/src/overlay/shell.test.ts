import type { MarkBox } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { buildTree, hitTest } from "./hit.js";
import { createShellCache, fileOf, shellFiles, shellNodes } from "./shell.js";

const box = (src: string, x: number, y: number, width: number, height: number, extra: Partial<MarkBox> = {}): MarkBox => ({
  src,
  tag: "div",
  x,
  y,
  width,
  height,
  ...extra,
});

// Ledgerly's Invoices screen: the app root and <main> in App.tsx, the Sidebar beside <main>, and inside <main> the
// page's PageHeader and Card (shared files, drawn by every page) and its own InvoiceTable.
const INVOICES: MarkBox[] = [
  box("src/App.tsx:40:5", 0, 0, 1280, 800, { component: "App" }),
  box("src/layout/Sidebar.tsx:20:5", 0, 0, 220, 800, { tag: "aside", component: "Sidebar" }),
  box("src/layout/Sidebar.tsx:24:9", 16, 80, 188, 32, { tag: "a", component: "Sidebar" }),
  box("src/App.tsx:42:7", 220, 0, 1060, 800, { tag: "main", component: "App" }),
  box("src/layout/PageHeader.tsx:11:5", 260, 40, 980, 60, { tag: "header", component: "PageHeader" }),
  box("src/layout/PageHeader.tsx:13:9", 260, 40, 300, 32, { tag: "h1", component: "PageHeader" }),
  box("src/components/Card.tsx:5:5", 260, 120, 980, 400, { component: "Card" }),
  box("src/billing/InvoiceTable.tsx:40:5", 260, 120, 980, 400, { tag: "table", component: "InvoiceTable" }),
  box("src/billing/InvoiceTable.tsx:52:9", 260, 160, 980, 40, { tag: "tr", component: "InvoiceTable" }),
];

const SHELL_FILES = ["src/App.tsx", "src/layout/Sidebar.tsx", "src/layout/PageHeader.tsx", "src/components/Card.tsx"];

describe("fileOf", () => {
  it("drops the line and column", () => {
    expect(fileOf("src/App.tsx:42:7")).toBe("src/App.tsx");
    expect(fileOf("src/App.tsx:42")).toBe("src/App.tsx");
    expect(fileOf("src/App.tsx")).toBe("src/App.tsx");
  });
});

describe("shellFiles", () => {
  it("is the files present on every route frame (the intersection)", () => {
    const s = shellFiles({
      invoices: ["src/App.tsx:40:5", "src/layout/Sidebar.tsx:20:5", "src/billing/InvoiceTable.tsx:40:5", "src/layout/PageHeader.tsx:11:5"],
      customers: ["src/App.tsx:40:5", "src/layout/Sidebar.tsx:24:9", "src/customers/CustomersPage.tsx:8:5", "src/layout/PageHeader.tsx:11:5"],
      dashboard: ["src/App.tsx:42:7", "src/layout/Sidebar.tsx:20:5", "src/dashboard/DashboardPage.tsx:3:3"],
    });
    expect([...s].sort()).toEqual(["src/App.tsx", "src/layout/Sidebar.tsx"]);
  });

  it("falls back to the routes' static layouts with fewer than two frames reporting", () => {
    expect([...shellFiles({}, ["src/layouts/Root.tsx"])]).toEqual(["src/layouts/Root.tsx"]);
    expect([...shellFiles({ a: [], b: ["src/App.tsx:1:1"] }, ["src/Root.tsx"])]).toEqual(["src/Root.tsx"]);
  });

  it("never classifies from one frame: its files alone are not the shell", () => {
    expect(shellFiles({ invoices: ["src/App.tsx:40:5", "src/billing/InvoiceTable.tsx:40:5"] }).size).toBe(0);
  });
});

describe("shellNodes", () => {
  const tree = buildTree(INVOICES);
  const shell = new Set(SHELL_FILES);

  it("the app root, <main> and the Sidebar are shell; what the page draws inside <main> is not", () => {
    const nodes = shellNodes(tree, shell);
    const tags = [...nodes].map((i) => `${INVOICES[i]!.tag}@${fileOf(INVOICES[i]!.src)}`).sort();
    expect(tags).toEqual(["a@src/layout/Sidebar.tsx", "aside@src/layout/Sidebar.tsx", "div@src/App.tsx", "main@src/App.tsx"]);
  });

  it("an error state, own content only inside the shared Card: the Card and the PageHeader stay the page's", () => {
    const tags = [...shellNodes(tree, shell)].map((i) => INVOICES[i]!.tag);
    expect(tags).not.toContain("header");
    expect(tags).not.toContain("h1");
  });

  it("a frame with no page of its own is all shell", () => {
    const placeholder = buildTree(INVOICES.filter((b) => !b.src.includes("InvoiceTable")));
    expect(shellNodes(placeholder, shell).size).toBe(placeholder.nodes.length);
  });

  it("an empty shell set classifies nothing", () => {
    expect(shellNodes(tree, new Set()).size).toBe(0);
  });

  it("blank <main>, a row and the sidebar: what a plain press would hit", () => {
    const cache = createShellCache();
    cache.set(shell);
    const blank = hitTest(tree, 700, 700)!;
    // The innermost instance around <main>: the App's root, written in App.tsx too.
    expect(fileOf(INVOICES[blank.i]!.src)).toBe("src/App.tsx");
    expect(cache.has(tree, blank.i)).toBe(true);
    const row = hitTest(tree, 700, 180)!;
    expect(fileOf(INVOICES[row.i]!.src)).toBe("src/billing/InvoiceTable.tsx");
    expect(cache.has(tree, row.i)).toBe(false);
    const heading = hitTest(tree, 300, 50)!;
    expect(cache.has(tree, heading.i)).toBe(false);
    const side = hitTest(tree, 100, 400, true)!;
    expect(INVOICES[side.i]!.tag).toBe("aside");
    expect(cache.has(tree, side.i)).toBe(true);
  });

  it("the cache starts again when the shell set changes", () => {
    const cache = createShellCache();
    cache.set(shell);
    const main = 3;
    expect(cache.has(tree, main)).toBe(true);
    cache.set(new Set(["src/layout/Sidebar.tsx"]));
    expect(cache.has(tree, main)).toBe(false);
  });
});
