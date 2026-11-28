import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogComponent, CatalogDetail } from "./components.js";
import { addableControls, newVariantProblem, variantAdded, variantControls } from "./library.js";
import { LibraryPanel } from "./LibraryPanel.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const variantProp = (values: string[]) => ({ name: "variant", type: values.map((v) => `"${v}"`).join(" | "), optional: true, values, default: "primary" });
const BUTTON: CatalogDetail = {
  name: "Button",
  file: "src/components/Button.tsx",
  line: 8,
  folder: "src/components",
  shared: true,
  props: [variantProp(["primary", "secondary"]), { name: "disabled", type: "boolean", optional: true }],
  extends: [],
  uses: 2,
  callSites: [],
  tokens: [],
};
const WITH_GHOST: CatalogDetail = { ...BUTTON, props: [variantProp(["primary", "secondary", "ghost"]), BUTTON.props[1]!] };
const LIST: CatalogComponent[] = [BUTTON];
const TOKENS = { files: [], tokens: [] };

const params = (el: Element) => Object.fromEntries(new URL(el.getAttribute("src")!).searchParams);

async function openButton() {
  fireEvent.click((await screen.findAllByTestId("library-item"))[0]!);
  await screen.findByRole("heading", { name: "<Button>" });
}

function fill(form: HTMLElement, name: string, from: string, look: string) {
  fireEvent.change(within(form).getByLabelText("Name"), { target: { value: name } });
  fireEvent.change(within(form).getByLabelText("Start from"), { target: { value: from } });
  fireEvent.change(within(form).getByLabelText("Look"), { target: { value: look } });
}

describe("Add variant model (#455)", () => {
  it("offers it on declared unions only, checks names, and reads the result", () => {
    const controls = variantControls(BUTTON);
    expect(addableControls(controls).map((c) => c.name)).toEqual(["variant"]);
    expect(newVariantProblem("ghost", ["primary"])).toBeNull();
    expect(newVariantProblem("primary", ["primary"])).toMatch(/already/);
    expect(newVariantProblem("two words", [])).toMatch(/letters/);
    expect(newVariantProblem(" ", [])).toMatch(/name/);
    expect(variantAdded(WITH_GHOST, "variant", "ghost")).toBe(true);
    expect(variantAdded(BUTTON, "variant", "ghost")).toBe(false);
  });
});

describe("Add variant in the Library panel (#455)", () => {
  const panel = (onAddVariant: Parameters<typeof LibraryPanel>[0]["onAddVariant"]) =>
    render(
      <LibraryPanel
        load={async () => LIST}
        loadDetail={async () => BUTTON}
        loadTokens={async () => TOKENS}
        appUrl={APP}
        onToken={vi.fn()}
        onFindInstances={vi.fn()}
        {...(onAddVariant ? { onAddVariant } : {})}
      />,
    );

  it("asks for name, base and look; then shows the new variant live next to the others", async () => {
    const onAdd = vi.fn(async () => ({ ok: true as const, detail: WITH_GHOST }));
    panel(onAdd);
    await openButton();
    fireEvent.click(screen.getByRole("button", { name: "Add variant…" }));
    const form = screen.getByRole("form", { name: "Add variant variant" });
    expect((within(form).getByLabelText("Start from") as HTMLSelectElement).value).toBe("primary");

    // Checked before anything runs.
    fill(form, "secondary", "secondary", "x");
    fireEvent.submit(form);
    expect(within(form).getByRole("alert").textContent).toMatch(/already/);
    fill(form, "ghost", "secondary", "");
    fireEvent.submit(form);
    expect(within(form).getByRole("alert").textContent).toMatch(/Describe/);
    expect(onAdd).not.toHaveBeenCalled();

    fill(form, "ghost", "secondary", "Transparent, accent text");
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(onAdd).toHaveBeenCalledWith("Button", { prop: "variant", value: "ghost", base: "secondary", description: "Transparent, accent text" });
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByTestId("library-variant-added").textContent).toContain('Added variant="ghost" to <Button>');
    const strip = screen.getByTestId("library-variant-strip");
    const frames = within(strip).getAllByTitle(/^Button variant=/);
    expect(frames.map((f) => params(f).props)).toEqual(['{"variant":"primary"}', '{"variant":"secondary"}', '{"variant":"ghost"}']);
    expect(strip.querySelector("[data-new]")!.textContent).toContain("ghost");
    // The choice is there and selected; the main preview renders it.
    const ghost = within(screen.getByRole("group", { name: "variant" })).getByRole("button", { name: "ghost" });
    expect(ghost.getAttribute("aria-pressed")).toBe("true");
    expect(params(screen.getByTestId("library-preview")).props).toBe('{"variant":"ghost"}');
  });

  it("shows the agent's message when it didn't add the value", async () => {
    panel(async () => ({ ok: false, message: 'Button\'s variant has no "ghost" after the edit. The agent said: I changed nothing' }));
    await openButton();
    fireEvent.click(screen.getByRole("button", { name: "Add variant…" }));
    const form = screen.getByRole("form");
    fill(form, "ghost", "primary", "Transparent");
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(within(form).getByRole("alert").textContent).toBe('Add variant failed: Button\'s variant has no "ghost" after the edit. The agent said: I changed nothing');
    expect(screen.queryByTestId("library-variant-strip")).toBeNull();
  });

  it("is not offered without an add-variant API", async () => {
    panel(undefined);
    await openButton();
    expect(screen.queryByRole("button", { name: "Add variant…" })).toBeNull();
  });
});

describe("Add variant in the app (#455)", () => {
  const PLAN = { prompt: "Add a new variant…\n- add-variant value: ghost", src: "src/components/Button.tsx:8:1", component: "Button", file: "src/components/Button.tsx" };
  const api = (after: CatalogDetail, message: string): InspaApi => {
    let edited = false;
    return {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => {
        edited = true;
        return { ok: true, message, files: ["src/components/Button.tsx"] };
      }),
      getComponents: vi.fn(async () => LIST),
      getComponent: vi.fn(async () => (edited ? after : BUTTON)),
      getTokens: vi.fn(async () => TOKENS),
      addVariantPlan: vi.fn(async () => PLAN),
    };
  };

  async function addGhost(a: InspaApi) {
    render(<App api={a} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    openPanel("Library");
    await openButton();
    fireEvent.click(screen.getByRole("button", { name: "Add variant…" }));
    const form = screen.getByRole("form", { name: "Add variant variant" });
    fill(form, "ghost", "secondary", "Transparent");
    await act(async () => {
      fireEvent.submit(form);
    });
  }

  it("runs the server's prompt as one edit on the component's definition", async () => {
    const a = api(WITH_GHOST, 'FakeAgent added variant="ghost" to <Button>');
    await addGhost(a);
    expect(a.addVariantPlan).toHaveBeenCalledWith({ component: "Button", prop: "variant", value: "ghost", base: "secondary", description: "Transparent" });
    expect(a.edit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(a.edit).mock.calls[0]![0]).toMatchObject({
      selection: { src: PLAN.src, component: "Button", scope: "component" },
      prompt: PLAN.prompt,
    });
    expect(await screen.findByTestId("library-variant-strip")).toBeTruthy();
  });

  it("marks the step failed with the agent's message when the prop didn't gain the value", async () => {
    await addGhost(api(BUTTON, "I restyled the button instead"));
    const alert = await screen.findByText(/^Add variant failed:/);
    expect(alert.textContent).toBe(
      'Add variant failed: <Button>\'s variant has no "ghost" after the edit. The agent said: I restyled the button instead',
    );
    expect(screen.queryByTestId("library-variant-strip")).toBeNull();
  });
});
