import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogComponent, CatalogDetail } from "./components.js";
import { LIBRARY_MESSAGE } from "./library.js";
import { LibraryPanel } from "./LibraryPanel.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel, panelTab } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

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
  comp("Button", "src/components", 2, {
    props: [{ name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" }],
  }),
  comp("StatusPill", "src/components", 1, { props: [{ name: "status", type: "InvoiceStatus", optional: false, values: ["Paid", "Overdue"] }] }),
  comp("PageHeader", "src/layout", 1),
];

const site = (line: number) => ({
  tag: "Button",
  file: "src/billing/InvoicesPage.tsx",
  line,
  column: 13,
  src: `src/billing/InvoicesPage.tsx:${line}:13`,
  props: [],
  spreads: [],
  text: "<Button>",
});
const BUTTON: CatalogDetail = {
  ...LIST[0]!,
  callSites: [site(32), site(33)],
  tokens: ["--color-accent", "--color-surface", "--color-surface-muted"],
};
const TOKENS = {
  files: ["src/tokens.css"],
  tokens: [
    { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
    { name: "--color-surface-muted", value: "#f3f4f6", file: "src/tokens.css" },
  ],
};

const api = (): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: APP })),
  edit: vi.fn(async () => ({ ok: true })),
  getComponents: vi.fn(async () => LIST),
  getComponent: vi.fn(async (id: string) => (id === "Button" ? BUTTON : Promise.reject(new Error("no")))),
  getTokens: vi.fn(async () => TOKENS),
});

const params = (el: HTMLElement) => Object.fromEntries(new URL(el.getAttribute("src")!).searchParams);

/** The single render answering from inside its iframe. */
function renderReport(frame: HTMLIFrameElement, data: object) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: LIBRARY_MESSAGE, ...data }, source: frame.contentWindow }));
  });
}

describe("Library panel (#338)", () => {
  it("lists shared components as live renders; reused ones only from two uses", async () => {
    render(
      <LibraryPanel
        load={async () => LIST}
        loadDetail={async () => BUTTON}
        loadTokens={async () => TOKENS}
        appUrl={APP}
        onToken={vi.fn()}
        onFindInstances={vi.fn()}
      />,
    );
    const items = await screen.findAllByTestId("library-item");
    expect(items.map((i) => i.querySelector(".ip-lib-card-name")!.textContent)).toEqual(["Button", "StatusPill"]);
    const thumb = screen.getByTitle("StatusPill thumbnail");
    expect(params(thumb)).toMatchObject({ name: "StatusPill", single: "1", props: '{"status":"Paid"}' });
  });

  it("says when there is no dev server yet, and when the render needs props", async () => {
    // Stable loaders: the rerender below changes only appUrl, so the detail is not reloaded and the
    // preview iframe is not remounted under us (#388: a remount's effect cleared the report under load).
    const load = async () => LIST;
    const loadDetail = async () => BUTTON;
    const loadTokens = async () => TOKENS;
    const onToken = vi.fn();
    const onFindInstances = vi.fn();
    const panel = (appUrl: string | null) => (
      <LibraryPanel load={load} loadDetail={loadDetail} loadTokens={loadTokens} appUrl={appUrl} onToken={onToken} onFindInstances={onFindInstances} />
    );
    const { rerender } = render(panel(null));
    fireEvent.click((await screen.findAllByTestId("library-item"))[0]!);
    expect(await screen.findByText(/once your app's dev server is up/)).toBeTruthy();
    rerender(panel(APP));
    const frame = (await screen.findByTestId("library-preview")) as HTMLIFrameElement;
    await act(async () => {}); // let the preview's message listener attach before it reports
    renderReport(frame, { ok: false, error: "Cannot read properties of undefined (reading 'toLowerCase')" });
    expect((await screen.findByTestId("library-needs-props")).textContent).toContain("<Button> needs props to render on its own");
    // A message from another window is ignored.
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: LIBRARY_MESSAGE, ok: true, tokens: [] }, source: window }));
    });
    expect(screen.getByTestId("library-needs-props")).toBeTruthy();
  });
});

describe("Library tab in the app (#338)", () => {
  it("Button → secondary + hover → tokens from the render; a token jumps to Tokens; Find instances selects them all", async () => {
    render(<App api={api()} search="" />);
    const canvas = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
    await act(async () => {});
    openPanel("Library");
    fireEvent.click((await screen.findAllByTestId("library-item"))[0]!);
    let frame = (await screen.findByTestId("library-preview")) as HTMLIFrameElement;
    expect(params(frame)).toMatchObject({ name: "Button", file: "src/components/Button.tsx", single: "1", props: '{"variant":"primary"}' });

    fireEvent.click(within(screen.getByRole("group", { name: "variant" })).getByRole("button", { name: "secondary" }));
    fireEvent.click(within(screen.getByRole("group", { name: "States" })).getByRole("button", { name: "Hover" }));
    frame = screen.getByTestId("library-preview") as HTMLIFrameElement;
    expect(params(frame)).toMatchObject({ props: '{"variant":"secondary"}', state: "hover" });
    expect(screen.getByRole("button", { name: "Hover" }).getAttribute("aria-pressed")).toBe("true");

    renderReport(frame, {
      ok: true,
      tokens: [{ name: "--color-surface-muted", prop: "background", selector: '.btn--secondary[data-inspa-force~="hover"]' }],
    });
    const list = screen.getByTestId("library-tokens");
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.querySelector(".ip-token-name")!.textContent)).toEqual([
      "--color-surface-muted",
      "--color-accent",
      "--color-surface",
    ]);
    expect(rows[0]!.textContent).toContain("background");
    expect(rows[0]!.querySelector("[data-testid=swatch]")).toBeTruthy();

    // Find instances: every call site, as one multi-selection on the canvas.
    const spy = vi.spyOn(canvas.contentWindow!, "postMessage");
    fireEvent.click(screen.getByRole("button", { name: "Find instances" }));
    expect(spy).toHaveBeenCalledWith(
      {
        type: "inspa:select-src",
        version: PROTOCOL_VERSION,
        src: "src/billing/InvoicesPage.tsx:32:13",
        srcs: ["src/billing/InvoicesPage.tsx:32:13", "src/billing/InvoicesPage.tsx:33:13"],
      },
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
    expect(screen.getByText(/No <Button> on this page/)).toBeTruthy();

    // A token jumps to it in the Tokens list (Components tab).
    fireEvent.click(rows[0]!);
    expect(panelTab("Components").getAttribute("aria-selected")).toBe("true");
    const focused = await screen.findByTitle(/^--color-surface-muted: #f3f4f6/);
    expect(focused.hasAttribute("data-focused")).toBe(true);
  });

  it("Show in library opens the selected component's entry", async () => {
    render(<App api={api()} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: "inspa:select",
            version: PROTOCOL_VERSION,
            src: "src/components/Button.tsx:10:10",
            source: { file: "src/components/Button.tsx", line: 10, column: 10 },
            component: "Button",
            usage: "src/billing/InvoicesPage.tsx:32:13",
            tag: "button",
            props: {},
            rect: { x: 0, y: 0, width: 10, height: 10 },
            label: "<Button> src/components/Button.tsx:10",
            text: "Export",
          },
          origin: APP,
        }),
      );
    });
    fireEvent.click(await screen.findByRole("button", { name: "Show in library" }));
    expect(panelTab("Library").getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("heading", { name: "<Button>" })).toBeTruthy();
    expect(params(await screen.findByTestId("library-preview"))).toMatchObject({ name: "Button", single: "1" });
  });
});
