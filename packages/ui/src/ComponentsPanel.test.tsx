import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogComponent, CatalogDetail } from "./components.js";
import { componentId, filterComponents, groupByFolder, harnessUrl } from "./components.js";
import { ComponentsPanel } from "./ComponentsPanel.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const comp = (name: string, folder: string, uses: number, extra: Partial<CatalogComponent> = {}): CatalogComponent => ({
  name,
  file: `${folder}/${name}.tsx`,
  line: 3,
  folder,
  shared: folder === "src/components",
  props: [],
  extends: [],
  uses,
  ...extra,
});

const LIST: CatalogComponent[] = [
  comp("Button", "src/components", 4, {
    props: [{ name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" }],
  }),
  comp("Card", "src/components", 1),
  comp("PageHeader", "src/layout", 2),
];

const BUTTON: CatalogDetail = {
  ...LIST[0]!,
  props: [
    ...LIST[0]!.props,
    { name: "label", type: "string", optional: false },
    { name: "type", type: "", optional: true, default: "button", inherited: true },
  ],
  extends: ["ButtonHTMLAttributes<HTMLButtonElement>"],
  callSites: [
    {
      tag: "Button",
      file: "src/billing/InvoicesPage.tsx",
      line: 32,
      column: 13,
      src: "src/billing/InvoicesPage.tsx:32:13",
      props: [{ name: "variant", value: "secondary", literal: true }],
      spreads: [],
      text: '<Button variant="secondary">',
    },
  ],
};

describe("component catalog helpers", () => {
  it("groups by folder in order, filters by name/folder/prop, and ids duplicates by file", () => {
    expect(groupByFolder(LIST).map((g) => [g.folder, g.shared, g.components.length])).toEqual([
      ["src/components", true, 2],
      ["src/layout", false, 1],
    ]);
    expect(filterComponents(LIST, "butt").map((c) => c.name)).toEqual(["Button"]);
    expect(filterComponents(LIST, "layout").map((c) => c.name)).toEqual(["PageHeader"]);
    expect(filterComponents(LIST, "variant").map((c) => c.name)).toEqual(["Button"]);
    expect(componentId(LIST[0]!, LIST)).toBe("Button");
    const dup = [...LIST, comp("Button", "src/legacy", 0)];
    expect(componentId(dup[3]!, dup)).toBe("src/legacy/Button.tsx#Button");
  });
});

describe("ComponentsPanel (#210)", () => {
  const setup = (onSelectSite = vi.fn(), missing: string | null = null) => {
    const loadDetail = vi.fn(async () => BUTTON);
    const utils = render(
      <ComponentsPanel load={async () => LIST} loadDetail={loadDetail} onSelectSite={onSelectSite} missing={missing} />,
    );
    return { loadDetail, onSelectSite, ...utils };
  };

  it("lists components grouped by folder with usage counts, and searches", async () => {
    setup();
    await screen.findByText("Button");
    const groups = screen.getAllByTestId("components-group");
    expect(groups.map((g) => within(g).getByRole("heading").textContent)).toEqual(["src/components 2", "src/layout 1"]);
    expect(within(groups[0]!).getAllByRole("button").map((b) => b.textContent)).toEqual(["Button4 uses", "Card1 use"]);
    fireEvent.change(screen.getByLabelText("Search components"), { target: { value: "head" } });
    expect(screen.queryByText("Button")).toBeNull();
    expect(screen.getByText("PageHeader")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search components"), { target: { value: "zzz" } });
    expect(screen.getByText(/No components match/)).toBeTruthy();
  });

  it("opens a component: props table with union values and defaults, extends, call sites", async () => {
    const { loadDetail, onSelectSite } = setup();
    fireEvent.click(await screen.findByText("Button"));
    expect(loadDetail).toHaveBeenCalledWith("Button");
    const table = await screen.findByTestId("props-table");
    const rows = within(table).getAllByRole("row").map((r) => [...r.querySelectorAll("td")].map((td) => td.textContent));
    expect(rows.slice(1)).toEqual([
      ["variant?", "primarysecondary", "primary"],
      ["label", "string", "—"],
      ["type?", "inherited", "button"],
    ]);
    expect(screen.getByText(/Also accepts the props of/).textContent).toContain("ButtonHTMLAttributes<HTMLButtonElement>");
    expect(screen.getByText("Used in 1 place")).toBeTruthy();
    fireEvent.click(screen.getByText('<Button variant="secondary">'));
    expect(onSelectSite).toHaveBeenCalledWith("src/billing/InvoicesPage.tsx:32:13");
    fireEvent.click(screen.getByText("← All components"));
    expect(await screen.findByText("Card")).toBeTruthy();
  });

  it("says when the clicked call site isn't on the current page", async () => {
    const { rerender, loadDetail, onSelectSite } = setup();
    fireEvent.click(await screen.findByText("Button"));
    fireEvent.click(await screen.findByText('<Button variant="secondary">'));
    rerender(
      <ComponentsPanel
        load={async () => LIST}
        loadDetail={loadDetail}
        onSelectSite={onSelectSite}
        missing="src/billing/InvoicesPage.tsx:32:13"
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("isn't on this page");
  });

  it("shows the empty state and load errors", async () => {
    render(<ComponentsPanel load={async () => []} loadDetail={vi.fn()} onSelectSite={vi.fn()} />);
    expect((await screen.findByTestId("components-empty")).textContent).toContain("src/components");
    cleanup();
    render(<ComponentsPanel load={() => Promise.reject(new Error("boom"))} loadDetail={vi.fn()} onSelectSite={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
  });
});

describe("Components tab in the app (#210)", () => {
  const APP = "http://localhost:5173";

  it("lists components in the System tab, and a call site click asks the canvas to select it", async () => {
    const api: InspaApi = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true })),
      getComponents: vi.fn(async () => LIST),
      getComponent: vi.fn(async () => BUTTON),
      getTokens: vi.fn(async () => ({ files: [], tokens: [] })),
    };
    render(<App api={api} search="" />);
    const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
    await act(async () => {});
    let spy = vi.spyOn(frame.contentWindow!, "postMessage");
    openPanel("Components");
    // The System view: no tokens (said once), the components by folder; a component opens to its props and uses.
    expect(await screen.findByTestId("tokens-empty")).toBeTruthy();
    fireEvent.click(await screen.findByText("Button"));
    // Opening it shows the component on its own on the canvas (#211).
    await screen.findByTestId("component-view-bar");
    expect(frame.getAttribute("src")).toBe(`${APP}/__inspa/component?name=Button&file=src%2Fcomponents%2FButton.tsx`);
    // A call site is in the app: back to the app, and select it once the overlay is ready.
    fireEvent.click(await screen.findByText('<Button variant="secondary">'));
    expect(screen.queryByTestId("component-view-bar")).toBeNull();
    expect(frame.getAttribute("src")).toBe(APP);
    expect(spy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "inspa:select-src" }), APP);
    spy = vi.spyOn(frame.contentWindow!, "postMessage"); // the frame navigated: a fresh window
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { type: "inspa:ready", version: PROTOCOL_VERSION }, origin: APP }),
      );
    });
    expect(spy).toHaveBeenCalledWith(
      { type: "inspa:select-src", version: PROTOCOL_VERSION, src: "src/billing/InvoicesPage.tsx:32:13" },
      APP,
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "inspa:select-missing", version: PROTOCOL_VERSION, src: "src/billing/InvoicesPage.tsx:32:13" },
          origin: APP,
        }),
      );
    });
    expect(screen.getByText(/isn't on this page/)).toBeTruthy();
    // From the app, a call site is selected right away.
    spy.mockClear();
    fireEvent.click(screen.getByText('<Button variant="secondary">'));
    expect(spy).toHaveBeenCalledWith(
      { type: "inspa:select-src", version: PROTOCOL_VERSION, src: "src/billing/InvoicesPage.tsx:32:13" },
      APP,
    );
  });

  it("component view (#211): Back to app, and View on canvas brings it back", async () => {
    const api: InspaApi = {
      getConfig: vi.fn(async () => ({ appUrl: `${APP}/invoices` })),
      edit: vi.fn(async () => ({ ok: true })),
      getComponents: vi.fn(async () => LIST),
      getComponent: vi.fn(async () => BUTTON),
      getTokens: vi.fn(async () => ({ files: [], tokens: [] })),
    };
    render(<App api={api} search="" />);
    const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
    openPanel("Components");
    fireEvent.click(await screen.findByText("Button"));
    const bar = await screen.findByTestId("component-view-bar");
    expect(bar.textContent).toContain("<Button>");
    expect(bar.textContent).toContain("src/components/Button.tsx");
    // The harness lives at the dev server's root, whatever page the app opened on.
    expect(frame.getAttribute("src")).toMatch(new RegExp(`^${APP}/__inspa/component\\?name=Button&`));
    expect(screen.getByTestId("component-view-note")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Back to app" }));
    expect(frame.getAttribute("src")).toBe(`${APP}/invoices`);
    fireEvent.click(screen.getByRole("button", { name: "View on canvas" }));
    expect(frame.getAttribute("src")).toContain("/__inspa/component?name=Button");
  });
});

describe("harnessUrl (#211)", () => {
  it("points at the harness on the app's origin, and is null for a bad URL", () => {
    expect(harnessUrl("http://localhost:5173/a/b?x=1", { name: "Card", file: "src/components/Card.tsx" })).toBe(
      "http://localhost:5173/__inspa/component?name=Card&file=src%2Fcomponents%2FCard.tsx",
    );
    expect(harnessUrl("not a url", { name: "Card", file: "x.tsx" })).toBeNull();
  });
});
