/** Insert from the Library in the UI (#339): Insert → drop in the app → /api/insert → the new element is selected. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogComponent, CatalogDetail } from "./components.js";
import { insertJsx, insertPrompt, insertSpec, takesChildren } from "./library.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel, panelTab } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const BUTTON: CatalogDetail = {
  name: "Button",
  file: "src/components/Button.tsx",
  line: 8,
  folder: "src/components",
  shared: true,
  props: [{ name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" }],
  extends: ["ButtonHTMLAttributes<HTMLButtonElement>"],
  uses: 2,
  callSites: [],
  tokens: [],
};
const LIST: CatalogComponent[] = [BUTTON];
const HEADER = {
  src: "src/layout/PageHeader.tsx:11:5",
  usage: "src/billing/InvoicesPage.tsx:27:7",
  component: "PageHeader",
  tag: "header",
  site: "src/billing/InvoicesPage.tsx:27:7",
};
const NEW = "src/billing/InvoicesPage.tsx:36:7";

function fromApp(data: Record<string, unknown>, source?: Window | null) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data }, ...(source ? { source } : {}) }));
  });
}

async function setup(insert: InspaApi["insert"]) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"], message: "done" })),
    undo: vi.fn(async () => ({ files: [] })),
    getComponents: vi.fn(async () => LIST),
    getComponent: vi.fn(async () => BUTTON),
    getTokens: vi.fn(async () => ({ files: [], tokens: [] })),
    insert,
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  const posted: Array<Record<string, unknown>> = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void posted.push(m as Record<string, unknown>));
  await act(async () => {});
  fromApp({ type: "inspa:ready", url: `${APP}/invoices` }, frame.contentWindow);
  openPanel("Library");
  fireEvent.click(await screen.findByRole("button", { name: /^Button,/ }));
  await screen.findByRole("heading", { name: "<Button>" });
  return { api, frame, posted };
}

describe("Insert from the Library (#339)", () => {
  it("Insert → the overlay asks for a spot → the drop writes it → the new element is selected in the Inspector", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const insert = vi.fn(async () => ({
        file: "src/billing/InvoicesPage.tsx",
        src: NEW,
        files: ["src/billing/InvoicesPage.tsx"],
        message: "Inserted <Button> after <PageHeader>",
        step: 1,
        jsx: "<Button>Button</Button>",
        imported: false,
      }));
      const { api, frame, posted } = await setup(insert);
      fireEvent.click(screen.getByRole("button", { name: "Insert" }));
      expect(posted.at(-1)).toMatchObject({ type: "inspa:insert-begin", label: "<Button>" });
      expect(screen.getByTestId("insert-banner").textContent).toContain("<Button>");

      fromApp({ type: "inspa:insert-drop", target: HEADER, where: "after" }, frame.contentWindow);
      await act(async () => {});
      expect(insert).toHaveBeenCalledWith({
        target: HEADER.site,
        where: "after",
        component: { name: "Button", file: "src/components/Button.tsx" },
        props: {},
        children: "Button",
        route: "/invoices",
      });
      expect(api.edit).not.toHaveBeenCalled();
      expect(screen.queryByTestId("insert-banner")).toBeNull();
      expect(document.body.textContent).toContain("Inserted <Button> after <PageHeader>");

      // Hot reload: it asks the app to select the new element until it is there.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(posted.filter((m) => m.type === "inspa:select-src" && m.src === NEW).length).toBeGreaterThan(0);
      fromApp(
        {
          type: "inspa:select",
          src: "src/components/Button.tsx:10:10",
          source: { file: "src/components/Button.tsx", line: 10, column: 10 },
          component: "Button",
          usage: NEW,
          tag: "button",
          props: {},
          rect: { x: 0, y: 0, width: 10, height: 10 },
          label: "<Button>",
          text: "Button",
        },
        frame.contentWindow,
      );
      expect(panelTab("Inspector").getAttribute("aria-selected")).toBe("true");
      expect(document.body.textContent).toContain("Inserted <Button> after <PageHeader>"); // the result stays
      const n = posted.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(posted.slice(n).some((m) => m.type === "inspa:select-src")).toBe(false); // found: no more retries
    } finally {
      vi.useRealTimers();
    }
  });

  it("a tab picked while the new element is still loading stays: its selection doesn't force Design (#618)", async () => {
    // Swap (#405) and Duplicate (#381) select their result through the same `selectInserted`.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const insert = vi.fn(async () => ({
        file: "src/billing/InvoicesPage.tsx",
        src: NEW,
        files: ["src/billing/InvoicesPage.tsx"],
        message: "Inserted <Button> after <PageHeader>",
        step: 1,
        jsx: "<Button>Button</Button>",
        imported: false,
      }));
      const { frame, posted } = await setup(insert);
      fireEvent.click(screen.getByRole("button", { name: "Insert" }));
      fromApp({ type: "inspa:insert-drop", target: HEADER, where: "after" }, frame.contentWindow);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(posted.some((m) => m.type === "inspa:select-src" && m.src === NEW)).toBe(true);
      // The person opens Changes before hot reload has rendered the new element.
      openPanel("History");
      expect(panelTab("History").getAttribute("aria-selected")).toBe("true");
      fromApp(
        {
          type: "inspa:select",
          src: "src/components/Button.tsx:10:10",
          source: { file: "src/components/Button.tsx", line: 10, column: 10 },
          component: "Button",
          usage: NEW,
          tag: "button",
          props: {},
          rect: { x: 0, y: 0, width: 10, height: 10 },
          label: "<Button>",
          text: "Button",
        },
        frame.contentWindow,
      );
      expect(panelTab("History").getAttribute("aria-selected")).toBe("true");
      expect(panelTab("Inspector").getAttribute("aria-selected")).toBe("false");
      const n = posted.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(posted.slice(n).some((m) => m.type === "inspa:select-src")).toBe(false); // found: no more retries
    } finally {
      vi.useRealTimers();
    }
  });

  it("Esc or Cancel ends it, and tells the app", async () => {
    const { posted } = await setup(vi.fn());
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("insert-banner")).toBeNull();
    expect(posted.at(-1)).toMatchObject({ type: "inspa:insert-cancel" });
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("insert-banner")).toBeNull();
  });

  it("a refusal the agent can do goes to the agent with the same insert", async () => {
    const insert = vi.fn(async () => {
      throw new ApiError("<PageHeader> is used without children here", 422, "inside");
    });
    const { api, frame } = await setup(insert);
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));
    fromApp({ type: "inspa:insert-drop", target: HEADER, where: "inside" }, frame.contentWindow);
    await act(async () => {});
    expect(api.edit).toHaveBeenCalledTimes(1);
    const req = (api.edit.mock.calls[0] as unknown as [{ selection: { src: string; usage?: string }; prompt: string }])[0];
    expect(req.selection).toMatchObject({ src: HEADER.src, usage: HEADER.usage, component: "PageHeader" });
    expect(req.prompt).toBe(
      "Insert <Button>Button</Button> inside this element (as its last child), importing Button from src/components/Button.tsx if the file doesn't import it yet. Change nothing else.",
    );
  });
});

describe("insert model (#339)", () => {
  it("drops props equal to the default and adds stand-in children when it shows them", () => {
    expect(insertSpec(BUTTON, { variant: "primary" })).toEqual({ name: "Button", file: BUTTON.file, props: {}, children: "Button" });
    expect(insertSpec(BUTTON, { variant: "secondary" }).props).toEqual({ variant: "secondary" });
    const pill = { ...BUTTON, name: "StatusPill", extends: [], props: [{ name: "status", type: "Status", optional: false, values: ["Paid"] }] };
    expect(insertSpec(pill, { status: "Paid" })).toEqual({ name: "StatusPill", file: BUTTON.file, props: { status: "Paid" } });
    expect(takesChildren({ props: [{ name: "children", type: "ReactNode", optional: false }], extends: [] })).toBe(true);
    expect(insertJsx({ name: "Card", props: { title: 'a "b"', n: 2, open: true } })).toBe('<Card title={"a \\"b\\""} n={2} open />');
    expect(insertPrompt({ name: "Card", file: "src/Card.tsx", props: {} }, "before")).toContain("Insert <Card /> before this element");
  });
});
