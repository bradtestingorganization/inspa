// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createOverlayStore, type ElementRef, OverlayContext } from "../overlay/selection.js";
import { EditorContext } from "../stores.js";
import { createViewStore } from "../view.js";
import type { VariantGroupLite, VariantRow, VariantWrite } from "./propsCommands.js";
import { VariantsSection } from "./Variants.js";
import { variantName, variantPick } from "./variantModel.js";

afterEach(cleanup);

const variant: VariantRow = { name: "variant", kind: "choice", values: ["default", "outline", "ghost"], default: "default" };
const loading: VariantRow = { name: "isLoading", kind: "switch", values: [] };
const el = { frameId: "f", src: "src/ui/button.tsx:9:5", usage: "src/App.tsx:4:3", nth: 0, name: "Button", isComponent: true } as ElementRef;
const button = (props: VariantRow[]): VariantGroupLite => ({ component: "Button", src: "src/App.tsx:4:3", spreads: false, props });
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const overlay = createOverlayStore(createViewStore({}));

function show(groups: () => VariantGroupLite[], setVariant: (w: VariantWrite) => Promise<void>, at = el) {
  const commands = { getVariants: vi.fn(async () => groups()), setVariant };
  render(
    <EditorContext value={{ commands } as never}>
      <OverlayContext value={overlay}>
        <VariantsSection el={at} route="/" />
      </OverlayContext>
    </EditorContext>,
  );
  return commands;
}
const menu = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Variant" });

it("shows the default, and writes a pick where the component is used", async () => {
  let now = [button([variant, loading])];
  const set = vi.fn(async (w: VariantWrite) => {
    if (w.value.kind === "string") now = [button([{ ...variant, current: { kind: "string", value: w.value.value } }, loading])];
  });
  const { getVariants } = show(() => now, set);
  await settle();
  expect(getVariants).toHaveBeenCalledWith(el.usage);
  expect(menu().value).toBe("default");
  fireEvent.change(menu(), { target: { value: "ghost" } });
  expect(menu().value).toBe("ghost");
  await settle();
  expect(set).toHaveBeenCalledWith({
    component: "Button",
    src: "src/App.tsx:4:3",
    name: "variant",
    value: { kind: "string", value: "ghost" },
    expect: null,
    route: "/",
  });
  // Two picks at once: the second goes from what the first wrote.
  fireEvent.change(menu(), { target: { value: "outline" } });
  fireEvent.change(menu(), { target: { value: "default" } });
  await settle();
  expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ value: { kind: "remove" }, expect: "outline" }));
  fireEvent.click(screen.getByRole("switch", { name: "Is loading" }));
  expect(screen.getByRole("switch", { name: "Is loading" }).getAttribute("aria-checked")).toBe("true");
  await settle();
  expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ name: "isLoading", value: { kind: "boolean", value: true } }));
});

it("springs back and says why when a pick can't be saved", async () => {
  show(
    () => [button([variant])],
    async () => {
      throw new Error("Couldn't save that. It's back as it was.");
    },
  );
  await settle();
  fireEvent.change(menu(), { target: { value: "ghost" } });
  await settle();
  expect(menu().value).toBe("default");
  expect(screen.getByRole("status").textContent).toContain("Couldn't save that");
});

it("names the button a link is drawn as, and leaves one set in code alone", async () => {
  const link = { ...el, name: "Link", src: "src/App.tsx:5:5", usage: undefined } as unknown as ElementRef;
  show(() => [button([{ ...variant, current: { kind: "expression", value: 'on ? "ghost" : "outline"' } }])], vi.fn(), link);
  await settle();
  expect(screen.getByText("Button variants")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Variant, set in code" }).textContent).toContain('on ? "ghost"');
  expect(screen.queryByRole("combobox")).toBeNull();
});

it("shows nothing for something with no variants", async () => {
  show(() => [], vi.fn());
  await settle();
  expect(screen.queryByTestId("editor-variants")).toBeNull();
});

it("says what a pick writes", () => {
  expect(variantPick(variant, "default", false).value).toEqual({ kind: "remove" });
  expect(variantPick(variant, "default", true).value).toEqual({ kind: "string", value: "default" });
  expect(variantPick({ ...variant, values: ["1", "2"], numbers: ["1", "2"], default: "1" }, "2", false).value).toEqual({ kind: "number", value: 2 });
  expect(variantPick(loading, "false", false).value).toEqual({ kind: "remove" });
  expect(variantPick({ ...loading, default: "true" }, "false", false).value).toEqual({ kind: "boolean", value: false });
  expect([variantName("iconPosition"), variantName("size"), variantName("data-tone")]).toEqual(["Icon position", "Size", "Data tone"]);
});

it("asks for the only use of a component when the page doesn't say where it is used", async () => {
  const { usage: _none, ...lost } = el;
  const set = vi.fn(async () => undefined);
  const { getVariants } = show(() => [button([variant])], set, lost as ElementRef);
  await settle();
  expect(getVariants).toHaveBeenCalledWith(el.src, "Button");
  expect(screen.getByText("Variants")).toBeTruthy();
  fireEvent.change(menu(), { target: { value: "ghost" } });
  await settle();
  expect(set).toHaveBeenCalledWith(expect.not.objectContaining({ within: expect.anything() }));
});
