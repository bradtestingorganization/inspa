import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const A = "src/App.tsx:12:7";
const B = "src/App.tsx:20:7";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
  { name: "--color-surface", value: "#ffffff", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-4", value: "16px", file: "src/tokens.css" },
  { name: "--radius-sm", value: "4px", file: "src/tokens.css" },
  { name: "--radius-md", value: "8px", file: "src/tokens.css" },
];

const PRIMARY = {
  width: "120px",
  height: "32px",
  padding: "8px 16px",
  margin: "0px",
  gap: "normal",
  display: "inline-block",
  "font-size": "14px",
  "font-weight": "500",
  "line-height": "20px",
  color: "rgb(255, 255, 255)",
  "background-color": "rgb(43, 89, 255)",
  border: "0px none rgb(255, 255, 255)",
  "border-radius": "4px",
  "box-shadow": "none",
};
const SECONDARY = { ...PRIMARY, width: "96px", padding: "8px", color: "rgb(43, 89, 255)", "background-color": "rgb(255, 255, 255)", "border-radius": "8px" };

function selectMsg(src: string, component: string, line: number): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src,
    source: { file: "src/App.tsx", line, column: 7 },
    component,
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: `<${component}> src/App.tsx:${line}`,
    text: component,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

function mockApi(): InspaApi & { edit: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens: TOKENS })),
    edit: vi.fn(async (): Promise<EditResult> => ({ ok: true, files: ["src/App.tsx"] })),
  };
}

async function select(src: string, component: string, line: number, style: Record<string, string>) {
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src, style });
  post(selectMsg(src, component, line));
  await act(async () => {});
}

async function setup() {
  const api = mockApi();
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  openPanel("Inspector");
  await select(A, "PrimaryButton", 12, PRIMARY);
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  await within(panel).findByRole("button", { name: "Larger padding" }); // tokens loaded
  return { api, panel };
}

describe("copy and paste style (#306)", () => {
  it("two instances of one component: History names each call site, not the shared definition", async () => {
    const { api, panel } = await setup();
    const DEF = "src/components/Button.tsx:10:3";
    const NEW = "src/billing/InvoicesPage.tsx:33:9";
    const EXPORT = "src/billing/InvoicesPage.tsx:32:9";
    const inst = (usage: string, line: number, style: Record<string, string>) => {
      post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: DEF, usage, style });
      post({
        ...selectMsg(DEF, "Button", 10),
        source: { file: "src/components/Button.tsx", line: 10, column: 3 },
        usage,
        label: `<Button> src/billing/InvoicesPage.tsx:${line}`,
      });
    };
    inst(NEW, 33, PRIMARY);
    await act(async () => {});
    fireEvent.click(within(panel).getByRole("button", { name: "Copy style" }));
    await within(panel).findByTestId("clip-chip");
    inst(EXPORT, 32, SECONDARY);
    await act(async () => {});
    fireEvent.click(within(panel).getByRole("button", { name: "Paste style" }));
    const list = await within(panel).findByTestId("paste-checklist");
    expect(list.textContent).toContain("Pasting <Button> src/billing/InvoicesPage.tsx:33");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.selection.src).toBe(EXPORT);
    expect(req.prompt.split("\n")[0]).toBe(
      "Paste style from <Button> src/billing/InvoicesPage.tsx:33 onto <Button> src/billing/InvoicesPage.tsx:32.",
    );
  });

  it("copy on A, select B, paste, untick one field, Apply: one edit with the token changes on B only", async () => {
    const { api, panel } = await setup();
    const paste = within(panel).getByRole("button", { name: "Paste style" });
    expect((paste as HTMLButtonElement).disabled).toBe(true);
    expect(paste.getAttribute("title")).toMatch(/Nothing copied yet/);

    fireEvent.click(within(panel).getByRole("button", { name: "Copy style" }));
    expect((await within(panel).findByTestId("clip-chip")).textContent).toBe("Copied from <PrimaryButton>");

    await select(B, "SecondaryButton", 20, SECONDARY);
    expect(within(panel).getByTestId("inspector-target").textContent).toContain("SecondaryButton");
    fireEvent.click(within(panel).getByRole("button", { name: "Paste style" }));

    const list = await within(panel).findByTestId("paste-checklist");
    const box = (label: string) => within(list).getByRole("checkbox", { name: new RegExp(`^${label}`) }) as HTMLInputElement;
    // Fields B already has (margin, font…) are skipped; on-system rows start ticked.
    expect(within(list).queryByRole("checkbox", { name: /^Margin/ })).toBeNull();
    expect(box("Background").checked).toBe(true);
    expect(box("Colour").checked).toBe(true);
    expect(box("Radius").checked).toBe(true);
    expect(box("Padding").checked).toBe(true);
    // Off-system (120px wide) is flagged and not pasted unless ticked.
    expect(box("Width").checked).toBe(false);
    expect(within(list).getByTestId("paste-off-width").textContent).toMatch(/off-system, not pasted unless ticked/);
    expect(within(panel).getByTestId("inspector-pending").textContent).toBe("4 changes previewing");

    fireEvent.click(box("Background"));
    expect(box("Background").checked).toBe(false);
    expect(within(panel).getByTestId("inspector-pending").textContent).toBe("3 changes previewing");

    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.selection.src).toBe(B);
    expect(req.prompt.split("\n")[0]).toBe("Paste style from <PrimaryButton> src/App.tsx:12 onto <SecondaryButton> src/App.tsx:20.");
    expect(req.prompt).toContain("- color: var(--color-surface) (token --color-surface)");
    expect(req.prompt).toContain("- border-radius: var(--radius-sm) (token --radius-sm)");
    expect(req.prompt).toContain("- padding: var(--space-2) var(--space-4)");
    expect(req.prompt).not.toContain("background-color");
    expect(req.prompt).not.toContain("width");
    expect(req.prompt).not.toContain("src/App.tsx:12:7 ");
    await waitFor(() => expect(within(panel).queryByTestId("paste-checklist")).toBeNull());
  });

  it("⌥⌘C / ⌥⌘V copy and paste outside text fields; an off-system row can take its nearest token", async () => {
    const { panel } = await setup();
    fireEvent.keyDown(document.body, { key: "ç", metaKey: true, altKey: true });
    await within(panel).findByTestId("clip-chip");
    await select(B, "SecondaryButton", 20, SECONDARY);
    fireEvent.keyDown(document.body, { key: "√", metaKey: true, altKey: true });
    const list = await within(panel).findByTestId("paste-checklist");
    fireEvent.click(within(list).getByRole("button", { name: "use --space-4" }));
    const width = within(list).getByRole("checkbox", { name: /^Width/ }) as HTMLInputElement;
    expect(width.checked).toBe(true);
    expect(within(list).queryByTestId("paste-off-width")).toBeNull();
    expect((within(panel).getByLabelText("Width") as HTMLInputElement).value).toBe("var(--space-4)");
  });

  it("pasting onto an element that already matches says so", async () => {
    const { panel } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Copy style" }));
    await within(panel).findByTestId("clip-chip");
    await select(B, "SecondaryButton", 20, PRIMARY);
    fireEvent.click(within(panel).getByRole("button", { name: "Paste style" }));
    expect((await within(panel).findByTestId("paste-empty")).textContent).toMatch(/Already matches/);
    expect(within(panel).getByTestId("inspector-pending").textContent).toBe("No changes");
  });
});
