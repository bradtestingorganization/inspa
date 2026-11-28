// Simple's selection is an outline and a plain name; Pro adds the instance's props and slots (#15; master doc
// › Simple and Pro, "What each depth shows", Selection). The Design tab's Instance props and Slots, and the element
// bar's prop picks, show only in Pro.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogDetail } from "./components.js";
import { ElementBar } from "./ElementBar.js";
import { depthStore } from "./modes/index.js";
import { PROTOCOL_VERSION, type Selection } from "./protocol.js";
import { selectionProps } from "./selectionDepth.js";
import { openPanel } from "./test/panels.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

const APP = "http://localhost:5173";
const DEF = "src/components/Button.tsx:10:10";
const USE = "src/billing/InvoicesPage.tsx:32:13";

const detail: CatalogDetail = {
  name: "Button",
  file: "src/components/Button.tsx",
  line: 8,
  folder: "src/components",
  shared: true,
  props: [
    { name: "variant", type: `"primary" | "secondary"`, optional: true, values: ["primary", "secondary"], default: "primary" },
    { name: "disabled", type: "boolean", optional: true, default: "false" },
  ],
  extends: [],
  uses: 1,
  callSites: [{ tag: "Button", file: "src/billing/InvoicesPage.tsx", line: 32, column: 13, src: USE, props: [], spreads: [], text: `<Button variant="secondary">` }],
};

const readProps = async (src: string) => ({ tag: "Button", props: [{ name: "variant", kind: "string" as const, value: "secondary", line: 32 }], spreads: [], src });

const instance: Selection = {
  src: DEF,
  source: { file: "src/components/Button.tsx", line: 10, column: 10 },
  component: "Button",
  usage: USE,
  tag: "button",
  props: {},
  rect: { x: 40, y: 120, width: 80, height: 30 },
  label: "<Button> src/components/Button.tsx:10",
  text: "Export",
};

describe("selectionProps", () => {
  it("is Pro only", () => {
    expect(selectionProps("pro")).toBe(true);
    expect(selectionProps("simple")).toBe(false);
  });
});

describe("the element bar's prop picks", () => {
  const renderBar = () =>
    render(
      <ElementBar
        selection={instance}
        computed={{ display: "inline-flex" }}
        zoom={100}
        loadTokens={async () => ({ tokens: [] })}
        onPick={vi.fn()}
        props={{ loadDetail: async () => detail, readProps, onSet: vi.fn(async () => true) }}
      />,
    );

  it("shows them in Pro", async () => {
    renderBar();
    expect(await screen.findByTestId("ebar-prop-variant")).toBeTruthy();
    expect(screen.getByTestId("ebar-prop-disabled")).toBeTruthy();
  });

  it("hides them in Simple, and brings them back on the switch to Pro", async () => {
    act(() => depthStore.set("simple"));
    renderBar();
    await act(async () => {});
    expect(screen.queryByTestId("ebar-prop-variant")).toBeNull();
    expect(screen.queryByTestId("ebar-prop-disabled")).toBeNull();
    act(() => depthStore.set("pro"));
    expect(await screen.findByTestId("ebar-prop-variant")).toBeTruthy();
  });
});

describe("the Design tab's Instance props and Slots", () => {
  async function setup() {
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true, files: [] })),
      undo: vi.fn(async () => ({ files: [] })),
      usages: vi.fn(async () => 1),
      getComponent: vi.fn(async () => detail),
      readProps: vi.fn(readProps),
      editProp: vi.fn(async () => ({ file: "src/billing/InvoicesPage.tsx", src: USE, files: [], message: "", step: 1 })),
      // Never answers: the Slots group shows while it loads.
      readSlots: vi.fn(() => new Promise<never>(() => {})),
      editSlot: vi.fn(() => new Promise<never>(() => {})),
    } satisfies InspaApi;
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, type: "inspa:select", ...instance } }));
    });
    openPanel("Inspector");
    await act(async () => {});
  }

  it("shows both in Pro", async () => {
    await setup();
    expect(await screen.findByTestId("instance-props")).toBeTruthy();
    expect(screen.getByTestId("instance-slots")).toBeTruthy();
  });

  it("hides both in Simple, and brings them back on the switch to Pro", async () => {
    act(() => depthStore.set("simple"));
    await setup();
    expect(screen.queryByTestId("instance-props")).toBeNull();
    expect(screen.queryByTestId("instance-slots")).toBeNull();
    act(() => depthStore.set("pro"));
    expect(await screen.findByTestId("instance-props")).toBeTruthy();
    expect(screen.getByTestId("instance-slots")).toBeTruthy();
  });
});
