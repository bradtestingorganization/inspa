/** A screen-level prompt in the editor: what it is sent on (screenSelection). */
import { describe, expect, it } from "vitest";
import type { LayerNode } from "../protocol.js";
import { screenSelection } from "./useOmnibar.js";

let ids = 0;
const node = (src: string, component: string, tag: string, children: LayerNode[] = [], usage?: string, tokens?: Record<string, string>): LayerNode => ({
  id: `n${++ids}`,
  kind: usage ? "component" : "element",
  label: component,
  component,
  tag,
  src,
  ...(usage ? { usage } : {}),
  ...(tokens ? { tokens } : {}),
  children,
});
const token = (location: string) => `${location}#${"a".repeat(16)}.${"b".repeat(16)}`;

describe("screenSelection", () => {
  it("a page in a layout: the page's content in <main> at its call site, never the layout every page shares", () => {
    // /app/team of the sample app: <AppShell> (a <Sidebar>, then the page in <main>), from the router.
    const at = "src/pages/app/TeamPage.tsx:14:7";
    const nodes = [
      node(
        "src/components/layout/AppShell.tsx:12:5",
        "AppShell",
        "div",
        [
          node("src/components/layout/Sidebar.tsx:22:5", "Sidebar", "aside", [], "src/components/layout/AppShell.tsx:14:7"),
          node("src/components/layout/AppShell.tsx:18:7", "AppShell", "main", [
            node("src/components/layout/PageHeader.tsx:20:5", "PageHeader", "div", [], at, { [at]: token(at), "src/components/layout/PageHeader.tsx:20:5": token("src/components/layout/PageHeader.tsx:20:5") }),
          ]),
        ],
        "src/router.tsx:48:14",
      ),
    ];
    expect(screenSelection(nodes)).toEqual({
      src: at,
      component: "PageHeader",
      usage: at,
      scope: "instance",
      definition: "src/components/layout/PageHeader.tsx:20:5",
      // #1754: the layer is not the selection: its places go with the page's proof of them.
      tokens: { [at]: token(at), "src/components/layout/PageHeader.tsx:20:5": token("src/components/layout/PageHeader.tsx:20:5") },
    });
  });

  it("a page with no <main>: its outermost layer, at its definition", () => {
    const nodes = [node("src/App.tsx:5:3", "App", "div", [node("src/billing/InvoicesPage.tsx:12:7", "h1", "h1")], "src/main.tsx:9:5")];
    expect(screenSelection(nodes)).toEqual({ src: "src/App.tsx:5:3", component: "App", usage: "src/main.tsx:9:5", scope: "component" });
  });
});
