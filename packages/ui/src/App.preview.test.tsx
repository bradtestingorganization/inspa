/** Component scope preview in the UI (#260): Preview across usages → sheet → Keep (one step) or Discard. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { splitUsages } from "./ComponentPreview.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import type { ComponentPreviewInfo, VariantsClient } from "./variantsApi.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const DEF = "src/components/Button.tsx:10:10";
const USE = "src/billing/InvoicesPage.tsx:32:13";

const previewInfo: ComponentPreviewInfo = {
  id: "preview-button-a",
  branch: "inspa/preview-button-a",
  url: "http://localhost:6001/",
  component: "Button",
  file: "src/components/Button.tsx",
  prompt: "Rounder corners",
  pagePath: "/billing",
  summary: "Rounded the button",
  changedFiles: ["src/components/Button.tsx"],
  diffs: [],
  usages: [
    { src: USE, text: `<Button variant="secondary">`, before: "/api/component-preview/shot/0/before", after: "/api/component-preview/shot/0/after" },
    { src: "src/settings/Settings.tsx:8:5", text: "<Button>" },
  ],
};

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

async function setup(keep?: VariantsClient["keepPreview"]) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    usages: vi.fn(async () => 2),
  } satisfies InspaApi;
  const variants = {
    create: vi.fn(),
    list: vi.fn(async () => []),
    handoff: vi.fn(),
    previewComponent: vi.fn(async () => previewInfo),
    keepPreview: vi.fn(keep ?? (async () => ({ step: { n: 1, kind: "prompt", summary: "<Button> component edit, previewed across 2 usages" }, steps: 1 }))),
    discardPreview: vi.fn(async () => undefined),
  } satisfies VariantsClient;
  render(<App api={api} variantsClient={variants} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  fromApp({ type: "inspa:ready", url: `${APP}/billing?tab=open` });
  fromApp({
    type: "inspa:select",
    src: DEF,
    source: { file: "src/components/Button.tsx", line: 10, column: 10 },
    component: "Button",
    usage: USE,
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Button> src/components/Button.tsx:10",
    text: "Export",
  });
  await act(async () => {});
  return { api, variants };
}

async function previewIt() {
  fireEvent.click(screen.getByLabelText(/The .*Button.* component/));
  fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "Rounder corners" } });
  await act(async () => {});
  fireEvent.click(screen.getByTestId("preview-component"));
  await act(async () => {});
  return screen.findByTestId("component-preview");
}

describe("component preview (#260)", () => {
  it("is offered only for the component scope", async () => {
    await setup();
    expect(screen.queryByTestId("preview-component")).toBeNull();
    fireEvent.click(screen.getByLabelText(/The .*Button.* component/));
    await act(async () => {});
    expect(screen.getByTestId("preview-component")).toBeTruthy();
  });

  it("previews across the harness and usages, then Keep makes it one step without calling the agent directly", async () => {
    const { api, variants } = await setup();
    const sheet = await previewIt();
    expect(variants.previewComponent).toHaveBeenCalledWith({
      prompt: "Rounder corners",
      selection: expect.objectContaining({ src: DEF, scope: "component", component: "Button" }),
      pagePath: "/billing?tab=open",
    });
    expect(api.edit).not.toHaveBeenCalled();
    expect(sheet.getAttribute("data-state")).toBe("ready");
    // Harness: now (live app) and with the change (the preview's dev server).
    expect(screen.getByTitle("Component now").getAttribute("src")).toBe(`${APP}/__inspa/component?name=Button&file=src%2Fcomponents%2FButton.tsx`);
    expect(screen.getByTestId("preview-harness").getAttribute("src")).toBe("http://localhost:6001/__inspa/component?name=Button&file=src%2Fcomponents%2FButton.tsx");
    // Usages: close-ups for the first, the rest by location.
    const usage = screen.getAllByTestId("preview-usage");
    expect(usage).toHaveLength(1);
    expect(usage[0]!.querySelectorAll("img")).toHaveLength(2);
    expect(screen.getByTestId("preview-usages-rest").textContent).toContain("Settings.tsx:8");

    fireEvent.click(screen.getByTestId("preview-keep"));
    await act(async () => {});
    expect(variants.keepPreview).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("component-preview")).toBeNull();
    expect(document.body.textContent).toContain("<Button> component edit, previewed across 2 usages");
    expect((screen.getByLabelText("Describe the change") as HTMLInputElement).value).toBe("");
  });

  it("Discard closes the sheet and changes nothing", async () => {
    const { variants } = await setup();
    await previewIt();
    fireEvent.click(screen.getByTestId("preview-discard"));
    await act(async () => {});
    expect(variants.discardPreview).toHaveBeenCalledTimes(1);
    expect(variants.keepPreview).not.toHaveBeenCalled();
    expect(screen.queryByTestId("component-preview")).toBeNull();
  });

  it("a conflicting Keep shows the files and keeps the preview open", async () => {
    await setup(async () => {
      throw new ApiError("src/components/Button.tsx was edited by hand", 409, "conflict", ["src/components/Button.tsx"]);
    });
    await previewIt();
    fireEvent.click(screen.getByTestId("preview-keep"));
    await act(async () => {});
    const err = screen.getByTestId("preview-error");
    expect(err.getAttribute("data-conflict")).toBe("true");
    expect(err.textContent).toContain("src/components/Button.tsx");
    expect(screen.getByTestId("component-preview")).toBeTruthy();
  });

  it("splitUsages puts usages with close-ups first", () => {
    const { shot, rest } = splitUsages(previewInfo.usages);
    expect(shot.map((u) => u.src)).toEqual([USE]);
    expect(rest.map((u) => u.src)).toEqual(["src/settings/Settings.tsx:8:5"]);
  });
});
