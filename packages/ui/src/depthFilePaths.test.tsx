// Simple hides file paths (#31, `useDepthFlags().filePaths`): the selection chip, the steps and the omnibar
// name things plainly ("Stat card"); Pro keeps `src/Card.tsx:14`.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { EditResult } from "./EditResult.js";
import { elementChip, stepElements } from "./History.js";
import { depthStore } from "./modes/index.js";
import { chipLabel, plainName, PROTOCOL_VERSION, type SelectMessage, type Selection } from "./protocol.js";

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
