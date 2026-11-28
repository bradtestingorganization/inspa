import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApi, type ExportImageRequest } from "./api.js";
import { exportImageCommands } from "./commands.js";
import { copyPng, ExportImage, exportFileName, type ExportImageProps } from "./ExportImage.js";

afterEach(cleanup);
afterEach(() => vi.unstubAllGlobals());

const SEL = { src: "src/billing/InvoiceTable.tsx:11:5", tag: "table", component: "InvoiceTable" };
const PNG = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });

function setup(over: Partial<ExportImageProps> = {}) {
  const exportImage = vi.fn((_req: ExportImageRequest) => Promise.resolve(PNG));
  const download = vi.fn();
  const copy = vi.fn(() => Promise.resolve(true));
  const onClose = vi.fn();
  render(
    <ExportImage
      selection={SEL}
      exportImage={exportImage}
      route={() => ({ route: "/invoices" })}
      viewport={() => ({ width: 1024, height: 700 })}
      onClose={onClose}
      download={download}
      copy={copy}
      {...over}
    />,
  );
  return { exportImage, download, copy, onClose };
}

describe("exportFileName", () => {
  it("is <component-or-tag>-<route>@<scale>x.png", () => {
    expect(exportFileName({ target: "selection", component: "InvoiceTable", tag: "table", route: "/invoices", scale: 2 })).toBe("InvoiceTable-invoices@2x.png");
    expect(exportFileName({ target: "selection", tag: "td", route: "/invoices?state=empty", scale: 3 })).toBe("td-invoices-state-empty@3x.png");
    expect(exportFileName({ target: "screen", component: "X", route: "/", scale: 1 })).toBe("screen-home@1x.png");
    expect(exportFileName({ target: "selection", scale: 1 })).toBe("element-home@1x.png");
  });
});

describe("ExportImage", () => {
  it("defaults to the selection at 2x and downloads it with the canvas size and route", async () => {
    const { exportImage, download } = setup();
    expect(screen.getByTestId("export-target-selection").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("export-scale-2").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("export-filename").textContent).toBe("InvoiceTable-invoices@2x.png");
    fireEvent.click(screen.getByTestId("export-download"));
    await waitFor(() => expect(download).toHaveBeenCalledWith(PNG, "InvoiceTable-invoices@2x.png"));
    expect(exportImage).toHaveBeenCalledWith({ scale: 2, route: "/invoices", src: SEL.src, width: 1024, height: 700 });
    expect(screen.getByTestId("export-done").textContent).toBe("Downloaded InvoiceTable-invoices@2x.png.");
  });

  it("scale and target state: 3x whole screen sends no element and renames the file", async () => {
    const { exportImage, download } = setup();
    fireEvent.click(screen.getByTestId("export-scale-3"));
    fireEvent.click(screen.getByTestId("export-target-screen"));
    expect(screen.getByTestId("export-scale-3").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("export-scale-2").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("export-target-screen").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("export-filename").textContent).toBe("screen-invoices@3x.png");
    fireEvent.click(screen.getByTestId("export-download"));
    await waitFor(() => expect(download).toHaveBeenCalledWith(PNG, "screen-invoices@3x.png"));
    expect(exportImage).toHaveBeenCalledWith({ scale: 3, route: "/invoices", width: 1024, height: 700 });
  });

  it("no selection: only Whole screen; an instance exports by its call site", async () => {
    setup({ selection: null });
    expect((screen.getByTestId("export-target-selection") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("export-target-screen").getAttribute("aria-pressed")).toBe("true");
    cleanup();
    const { exportImage } = setup({ selection: { ...SEL, usage: "src/Page.tsx:9:11" } });
    fireEvent.click(screen.getByTestId("export-download"));
    await waitFor(() => expect(exportImage).toHaveBeenCalled());
    expect(exportImage.mock.calls[0]![0]).toMatchObject({ src: SEL.src, usage: "src/Page.tsx:9:11" });
  });

  it("Copy image puts it on the clipboard", async () => {
    const { copy, download } = setup();
    fireEvent.click(screen.getByTestId("export-copy"));
    await waitFor(() => expect(screen.getByTestId("export-done").textContent).toBe("Copied InvoiceTable-invoices@2x to the clipboard."));
    expect(copy).toHaveBeenCalledWith(PNG);
    expect(download).not.toHaveBeenCalled();
  });

  it("Copy image falls back to a download when the clipboard can't", async () => {
    const { download } = setup({ copy: () => Promise.resolve(false) });
    fireEvent.click(screen.getByTestId("export-copy"));
    await waitFor(() => expect(download).toHaveBeenCalledWith(PNG, "InvoiceTable-invoices@2x.png"));
    expect(screen.getByTestId("export-done").textContent).toMatch(/clipboard isn't available here, so InvoiceTable-invoices@2x\.png was downloaded instead/);
  });

  it("shows the error (with the install hint) when the export fails", async () => {
    setup({ exportImage: () => Promise.reject(new ApiError("No screenshot browser: offline. Install Microsoft Edge or Google Chrome…", 503, "no-browser")) });
    fireEvent.click(screen.getByTestId("export-download"));
    await waitFor(() => expect(screen.getByTestId("export-error").textContent).toMatch(/Couldn't export: No screenshot browser: offline\. Install Microsoft Edge/));
  });
});

describe("copyPng", () => {
  it("is false without ClipboardItem, true when clipboard.write works", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    expect(await copyPng(PNG)).toBe(false);
    const write = vi.fn(() => Promise.resolve());
    vi.stubGlobal("ClipboardItem", class {
      constructor(readonly items: Record<string, Blob>) {}
    });
    vi.stubGlobal("navigator", { clipboard: { write } });
    expect(await copyPng(PNG)).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRejectedValueOnce(new Error("denied"));
    expect(await copyPng(PNG)).toBe(false);
  });
});

describe("api.exportImage", () => {
  it("returns the PNG blob, and puts the install hint into the error", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { scale: number };
      if (body.scale === 2) return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { "content-type": "image/png" } });
      return new Response(JSON.stringify({ ok: false, reason: "no-browser", error: "No screenshot browser: offline.", hint: "Install Edge." }), { status: 503 });
    });
    const api = createApi("", fetchImpl as unknown as typeof fetch);
    const blob = await api.exportImage!({ scale: 2 });
    expect(blob.size).toBe(4);
    expect(fetchImpl.mock.calls[0]![0]).toBe("/api/export-image");
    await expect(api.exportImage!({ scale: 1 })).rejects.toMatchObject({ message: "No screenshot browser: offline. Install Edge.", status: 503, reason: "no-browser" });
  });
});

describe("exportImageCommands", () => {
  it("offers selection and screen; selection needs a selected element", () => {
    const open = vi.fn();
    const [sel, scr] = exportImageCommands({ enabled: true, hasSelection: false, open });
    expect(sel!.title).toBe("Export selection as PNG");
    expect(sel!.disabled).toBe(true);
    expect(scr!.disabled).toBe(false);
    scr!.run();
    expect(open).toHaveBeenCalledWith("screen");
    expect(exportImageCommands({ enabled: true, hasSelection: true, open })[0]!.disabled).toBe(false);
  });
});
