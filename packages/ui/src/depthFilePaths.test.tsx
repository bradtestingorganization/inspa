// Simple hides file paths (#31, `useDepthFlags().filePaths`): the selection chip, the steps and the omnibar
// name things plainly ("Stat card"); Pro keeps `src/Card.tsx:14`.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { EditResult } from "./EditResult.js";
import { elementChip, stepElements } from "./History.js";
import { depthStore } from "./modes/index.js";
import { chipLabel, plainName, PROTOCOL_VERSION, selectionName, type SelectMessage, type Selection } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";

const sel = {
  src: `${FILE}:42:7`,
  source: { file: FILE, line: 42, column: 7 },
  component: "InvoiceTable",
  tag: "td",
  props: {},
  rect: { x: 0, y: 0, width: 10, height: 10 },
  label: `<InvoiceTable> ${FILE}:42`,
  text: "Northwind",
} as Selection;

describe("plain names (#31)", () => {
  it("splits a component name into words", () => {
    expect(plainName("StatCard")).toBe("Stat card");
    expect(plainName("InvoiceTable")).toBe("Invoice table");
    expect(plainName("HTMLPreview")).toBe("HTML preview");
    expect(plainName("Button")).toBe("Button");
    expect(plainName("button")).toBe("button");
    expect(plainName("nav_bar-item")).toBe("nav bar item");
    expect(plainName("")).toBe("");
  });

  it("the chip label has the file and line only in Pro", () => {
    expect(chipLabel(sel)).toBe(`<InvoiceTable> ${FILE}:42`);
    expect(chipLabel(sel, true)).toBe(`<InvoiceTable> ${FILE}:42`);
    expect(chipLabel(sel, false)).toBe("Invoice table");
    expect(chipLabel({ ...sel, usageOf: { component: "DatePicker", from: "package", package: "date-kit" } }, false)).toBe("Date picker");
    expect(chipLabel({ ...sel, component: "" }, false)).toBe("td");
  });

  it("the selection's short name is <Component> in Pro and the same plain name as the chip in Simple", () => {
    expect(selectionName(sel)).toBe("<InvoiceTable>");
    expect(selectionName(sel, false)).toBe("Invoice table");
    expect(selectionName(sel, false)).toBe(chipLabel(sel, false));
    expect(selectionName({ ...sel, component: "" })).toBe("td");
    expect(selectionName({ ...sel, component: "" }, false)).toBe("td");
    expect(selectionName({ ...sel, usageOf: { component: "DatePicker", from: "package", package: "date-kit" } }, false)).toBe("Date picker");
  });

  it("a step's element chip drops the path in Simple", () => {
    expect(elementChip({ src: `${FILE}:42:7`, component: "InvoiceTable" }, false)).toBe("Invoice table");
    // Known only by where it is: nothing to show without the path.
    expect(elementChip({ src: "a.tsx:3" }, false)).toBeNull();
    expect(elementChip({ src: "a.tsx:3" })).toBe("a.tsx:3");
    expect(stepElements({ src: `${FILE}:42:7`, component: "StatusPill", count: 12 }, false)!.text).toBe("12 × Status pill");
    expect(stepElements({ src: `${FILE}:42:7`, component: "StatusPill", count: 12 })!.text).toBe(`12 × StatusPill · ${FILE}:42`);
  });
});

describe("an edit's result in Simple (#31)", () => {
  const outcome = {
    kind: "done" as const,
    files: [FILE, "src/tokens.css"],
    findings: [{ file: FILE, line: 44, kind: "color", value: "#ff0000" }],
  } as unknown as Parameters<typeof EditResult>[0]["outcome"];

  it("Pro lists each changed file and where each finding is", () => {
    render(<EditResult outcome={outcome} anchor={`${FILE}:42:7`} />);
    expect(screen.getByText("Changed 2 files")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Changed files" }).textContent).toContain(`${FILE}:42`);
    expect(screen.getByRole("list", { name: "Off-system values" }).textContent).toContain(`${FILE}:44`);
  });

  it("Simple keeps the count and the finding, without a path", () => {
    act(() => depthStore.set("simple"));
    render(<EditResult outcome={outcome} anchor={`${FILE}:42:7`} />);
    expect(screen.getByText("Changed 2 files")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Changed files" })).toBeNull();
    const findings = screen.getByRole("list", { name: "Off-system values" });
    expect(findings.textContent).not.toContain(FILE);
    expect(findings.textContent).not.toBe("");
  });
});

describe("the selection chip (#31)", () => {
  function selectMsg(): SelectMessage {
    return { type: "inspa:select", version: PROTOCOL_VERSION, ...sel } as SelectMessage;
  }

  it("names the component plainly in Simple and with its file and line in Pro", async () => {
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true as const, files: [] })),
    } satisfies InspaApi;
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: selectMsg(), origin: APP }));
    });
    const chip = await screen.findByTestId("selection-chip");
    expect(chip.textContent).toContain(`<InvoiceTable> ${FILE}:42`);
    act(() => depthStore.set("simple"));
    expect(chip.textContent).toContain("Invoice table");
    expect(chip.textContent).not.toContain(FILE);
    expect(chip.getAttribute("title")).not.toContain(FILE);
    act(() => depthStore.set("pro"));
    expect(chip.textContent).toContain(`${FILE}:42`);
  });
});

describe("Simple spells a selection one way (#31, QA on #112)", () => {
  function selectMsg(): SelectMessage {
    return { type: "inspa:select", version: PROTOCOL_VERSION, ...sel } as SelectMessage;
  }

  it("the Design tab head, the omnibar's element chip and the Inspector head all read the plain name", async () => {
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true as const, files: [] })),
    } satisfies InspaApi;
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    openPanel("Inspector");
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: selectMsg(), origin: APP }));
    });
    const panel = screen.getByRole("complementary", { name: "Inspector" });
    const head = () => screen.getByTestId("crumb-selection");
    // The omnibar's chips, as the dock's Ask tray shows them on focus.
    const tray = within(screen.getByTestId("dock")).getByTestId("dock-ask");
    fireEvent.focusIn(screen.getByLabelText("Describe the change"));
    await waitFor(() => expect(tray.hidden).toBe(false));
    const omniChip = () => within(tray).getByTestId("dock-ask-chips");
    await screen.findByTestId("design-src");
    // Pro: the component, its file and line.
    expect(head().textContent).toContain("<InvoiceTable>");
    expect(screen.getByTestId("design-src").textContent).toBe(`${FILE}:42`);
    expect(omniChip().textContent).toContain("<InvoiceTable>");
    expect(within(panel).getByTestId("inspector-target").textContent).toBe(`<InvoiceTable> ${FILE}:42`);
    expect(panel.querySelector(".ip-insp-title")!.textContent).toBe("InvoiceTable");
    const composer = () => screen.getByLabelText("Describe the change").getAttribute("placeholder");
    expect(composer()).toBe("Change <InvoiceTable>");

    act(() => depthStore.set("simple"));
    expect(head().textContent).toContain("Invoice table");
    expect(head().textContent).not.toContain("InvoiceTable");
    expect(screen.queryByTestId("design-src")).toBeNull();
    expect(omniChip().textContent).toContain("Invoice table");
    expect(omniChip().textContent).not.toContain("InvoiceTable");
    expect(omniChip().textContent).not.toContain(FILE);
    // The Inspector head is one line: the plain name as its title, no second spelling under it.
    const target = within(panel).getByTestId("inspector-target");
    expect(target.textContent).toBe("Invoice table");
    expect(target.getAttribute("aria-hidden")).toBeNull();
    expect(panel.querySelector(".ip-insp-head")!.textContent).not.toContain("InvoiceTable");
    expect(panel.querySelector(".ip-insp-head .ip-tokens-sub")).toBeNull();
    // The composer's placeholder names it the same way as the chip beside it (QA on #154).
    expect(composer()).toBe("Change Invoice table");

    act(() => depthStore.set("pro"));
    expect(head().textContent).toContain("<InvoiceTable>");
    expect(screen.getByTestId("design-src")).toBeTruthy();
    expect(composer()).toBe("Change <InvoiceTable>");
  });
});
