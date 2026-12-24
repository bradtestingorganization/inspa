import type { DocStore, OverlayCommands } from "@inspa/editor";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHostSelection } from "./hostSelection.js";

type ElementRef = Parameters<NonNullable<OverlayCommands["selected"]>>[0][number];

const el = (src: string, more: Partial<ElementRef> = {}): ElementRef => ({
  frameId: "s1",
  src,
  nth: 0,
  box: { x: 0, y: 0, width: 1, height: 1 },
  name: "button",
  isComponent: false,
  ...more,
});
const doc = { getState: () => ({ frames: [{ id: "s1", route: "/settings" }] }) } as unknown as DocStore;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("tells the server what is selected, once it settles, and when nothing is", () => {
  const sent: unknown[] = [];
  const { selected } = createHostSelection(doc, (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response("{}");
  }) as unknown as typeof fetch);
  selected([el("src/A.tsx:1:1")]);
  selected([el("src/B.tsx:2:3", { name: "Card", isComponent: true, usage: "src/App.tsx:9:5" }), el("src/A.tsx:1:1"), el("src/A.tsx:1:1", { nth: 1 })]);
  vi.runAllTimers();
  expect(sent).toEqual([{ src: "src/B.tsx:2:3", component: "Card", usage: "src/App.tsx:9:5", also: ["src/A.tsx:1:1"], page: "/settings" }]);
  selected([]);
  vi.runAllTimers();
  selected([]);
  vi.runAllTimers();
  expect(sent.slice(1)).toEqual([null]);
});
