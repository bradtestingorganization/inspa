/** Asset drop (#296): drop an icon on the canvas, then "Add to <folder>" or "Use here". */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type EditRequest, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { assetProblem, folderLabel, parseAssetsFolder, useHerePrompt } from "./assets.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";
const SRC = `${FILE}:42:7`;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';

function select() {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: APP,
        data: {
          type: "inspa:select",
          version: PROTOCOL_VERSION,
          src: SRC,
          source: { file: FILE, line: 42, column: 7 },
          component: "InvoiceTable",
          tag: "td",
          props: {},
          rect: { x: 0, y: 0, width: 10, height: 10 },
          label: `<InvoiceTable> ${FILE}:42`,
        },
      }),
    );
  });
}

function fakeApi() {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (req: EditRequest) => ({ ok: true, message: `did ${req.prompt}`, files: [FILE, "src/assets/star.svg"] })),
    getAssetsFolder: vi.fn(async () => ({ folder: "src/assets", source: "default" as const, kind: "bundled" as const })),
    addAsset: vi.fn(async (): Promise<{ path: string }> => ({ path: "src/assets/star.svg" })),
  } satisfies InspaApi;
}

async function setup(api = fakeApi()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return api;
}

const svgFile = (name = "Star.svg") => new File([SVG], name, { type: "image/svg+xml" });

/** Drag a file over the window, then drop it on the canvas's drop zone. */
async function dropOnCanvas(file: File) {
  act(() => {
    const ev = new Event("dragenter", { bubbles: true }) as Event & { dataTransfer: unknown };
    ev.dataTransfer = { types: ["Files"] };
    window.dispatchEvent(ev);
  });
  const zone = await screen.findByTestId("asset-dropzone");
  await act(async () => {
    fireEvent.drop(zone, { dataTransfer: { files: [file], types: ["Files"] } });
  });
  await screen.findByTestId("asset-name");
  await act(async () => {});
}

describe("asset drop (#296)", () => {
  it("drop on the canvas → shows the folder, Use here runs an edit with the asset and the selection", async () => {
    const api = await setup();
    select();
    await dropOnCanvas(svgFile());
    expect(screen.queryByTestId("asset-dropzone")).toBeNull();
    expect(screen.getByTestId("asset-name").textContent).toBe("Star.svg");
    expect(screen.getByTestId("asset-folder").textContent).toBe("Goes in src/assets/ (will be created)");
    expect(screen.getByTestId("asset-add").textContent).toBe("Add to src/assets");

    await act(async () => {
      fireEvent.click(screen.getByTestId("asset-use"));
    });
    await act(async () => {});
    expect(api.edit).toHaveBeenCalledTimes(1);
    const req = api.edit.mock.calls[0]![0];
    expect(req.selection.src).toBe(SRC);
    expect(req.prompt).toBe("Use the new asset Star.svg on this element (as its icon or image)");
    expect(req.asset).toEqual({ name: "Star.svg", mediaType: "image/svg+xml", data: btoa(SVG) });
    expect(screen.queryByTestId("asset-drop")).toBeNull();
  });

  it("Add to <folder> writes the file only; a server refusal (unsafe SVG) is shown and nothing is lost", async () => {
    const api = await setup();
    await dropOnCanvas(svgFile());
    // No selection: Use here needs one.
    expect((screen.getByTestId("asset-use") as HTMLButtonElement).disabled).toBe(true);
    api.addAsset.mockRejectedValueOnce(new ApiError("The SVG contains a <script>; remove it and drop it again", 400));
    await act(async () => {
      fireEvent.click(screen.getByTestId("asset-add"));
    });
    expect(screen.getByTestId("asset-note").textContent).toMatch(/<script>/);
    expect(screen.getByTestId("asset-name")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId("asset-add"));
    });
    expect(api.addAsset).toHaveBeenLastCalledWith({ name: "Star.svg", mediaType: "image/svg+xml", data: btoa(SVG) });
    expect(screen.getByTestId("asset-note").textContent).toBe("Added src/assets/star.svg");
    expect(screen.queryByTestId("asset-name")).toBeNull();
    expect(api.edit).not.toHaveBeenCalled();
  });

  it("the picker works too, and a wrong type or a too-big file gets a clear message", async () => {
    await setup();
    fireEvent.change(screen.getByTestId("asset-picker"), { target: { files: [new File(["x"], "a.gif", { type: "image/gif" })] } });
    expect((await screen.findByTestId("asset-note")).textContent).toContain("only SVG, PNG, JPEG or WebP");
    fireEvent.change(screen.getByTestId("asset-picker"), { target: { files: [svgFile("logo.svg")] } });
    expect((await screen.findByTestId("asset-name")).textContent).toBe("logo.svg");
  });
});

describe("asset model (#296)", () => {
  it("checks type and the 2 MB cap", () => {
    expect(assetProblem({ type: "image/svg+xml", size: 100 })).toBeNull();
    expect(assetProblem({ type: "image/png", size: 3 * 1024 * 1024, name: "big.png" })).toBe(
      "big.png: that file is 3.0 MB; assets can be at most 2 MB.",
    );
  });
  it("labels the folder and builds the Use here prompt", () => {
    expect(folderLabel({ folder: "public", source: "detected", kind: "public" })).toBe("public/ (found in your app)");
    expect(useHerePrompt("x.svg", "  as the header icon ")).toBe("as the header icon");
    expect(parseAssetsFolder({ folder: "src/assets", source: "config", kind: "bundled" })).toEqual({ folder: "src/assets", source: "config", kind: "bundled" });
    expect(parseAssetsFolder({})).toBeNull();
  });
});

describe("file drags that start over the app's frame (#314)", () => {
  const fromApp = (data: object) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
    });

  it("inspa:file-drag from the app shows the drop zone, which takes the drop", async () => {
    await setup();
    expect(screen.queryByTestId("asset-dropzone")).toBeNull();
    fromApp({ type: "inspa:file-drag" });
    const zone = await screen.findByTestId("asset-dropzone");
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { files: [svgFile()], types: ["Files"] } });
    });
    expect((await screen.findByTestId("asset-name")).textContent).toBe("Star.svg");
    expect(screen.queryByTestId("asset-dropzone")).toBeNull();
  });

  it("a file the overlay caught (inspa:file-drop) gets the same sheet; other origins are ignored", async () => {
    await setup();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { origin: "http://evil.test", data: { type: "inspa:file-drag", version: PROTOCOL_VERSION } }),
      );
    });
    expect(screen.queryByTestId("asset-dropzone")).toBeNull();
    fromApp({ type: "inspa:file-drag" });
    await screen.findByTestId("asset-dropzone");
    fromApp({ type: "inspa:file-drop", file: svgFile("logo.svg") });
    expect((await screen.findByTestId("asset-name")).textContent).toBe("logo.svg");
    await act(async () => {});
    expect(screen.queryByTestId("asset-dropzone")).toBeNull();
    expect(screen.getByTestId("asset-add").textContent).toBe("Add to src/assets");
  });

  it("without an API that can add assets, a forwarded drop does nothing", async () => {
    const { addAsset: _a, ...api } = fakeApi();
    await setup(api as unknown as ReturnType<typeof fakeApi>);
    fromApp({ type: "inspa:file-drop", file: svgFile() });
    await act(async () => {});
    expect(screen.queryByTestId("asset-drop")).toBeNull();
  });
});
