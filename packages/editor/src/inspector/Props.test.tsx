// @vitest-environment jsdom
// The Props section (IN-5): a pick made while the page reloads is written, never dropped (#1427).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createOverlayStore, OverlayContext } from "../overlay/selection.js";
import { createViewStore } from "../view.js";
import { PropsPanel } from "./Props.js";
import type { PropRow } from "./propsCommands.js";

afterEach(cleanup);

const variant: PropRow = { name: "variant", kind: "select", type: `"primary" | "ghost"`, values: ["primary", "ghost"], default: "primary" } as PropRow;
const at = (rev: string, line = 8) => ({ name: "Button", src: `src/Button.tsx:3:5#${rev}`, usage: `src/App.tsx:${line}:3#${rev}` });
const overlay = createOverlayStore(createViewStore({}));
const wrapper = ({ children }: { children: ReactNode }) => <OverlayContext value={overlay}>{children}</OverlayContext>;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

it("keeps the menu it is picked in through a reload, and writes at the newest place", async () => {
  const getProps = vi.fn(async ({ usage }: { component: string; usage?: string }) => ({ site: usage ?? null, props: [variant], slots: [] }));
  const setProp = vi.fn(async () => true);
  const show = (el: ReturnType<typeof at>) => <PropsPanel el={el} getProps={getProps} setProp={setProp} />;
  const { rerender } = render(show(at("a")), { wrapper });
  await settle();
  const menu = screen.getByRole("combobox", { name: "variant" });
  // The reload's read is still on its way when the pick is made.
  getProps.mockImplementation(() => new Promise(() => {}));
  rerender(show(at("b")));
  expect(screen.getByRole("combobox", { name: "variant" })).toBe(menu);
  fireEvent.change(menu, { target: { value: "ghost" } });
  await settle();
  expect(setProp).toHaveBeenCalledWith(expect.objectContaining({ site: at("b").usage, input: { kind: "select", choice: "ghost" } }));
  // Another instance: the rows go at once.
  rerender(show(at("b", 9)));
  await settle();
  expect(screen.queryByRole("combobox", { name: "variant" })).toBeNull();
});

it("says so when a pick can't be written", async () => {
  render(<PropsPanel el={at("a")} getProps={async () => ({ site: at("a").usage, props: [variant], slots: [] })} setProp={async () => false} />, { wrapper });
  await settle();
  fireEvent.change(screen.getByRole("combobox", { name: "variant" }), { target: { value: "ghost" } });
  await settle();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "variant" }).value).toBe("");
  expect(screen.getByRole("status")).toBeTruthy();
});
