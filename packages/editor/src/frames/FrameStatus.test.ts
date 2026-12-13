// #1728 (E04 FR-8): the crashed card's Ask to fix puts the error into the composer, so it shows only while a composer
// is mounted to take it. A viewer has no composer (Editor.tsx mounts it for prompt or comment): no dead button there.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { onComposerAttach } from "../composer/attach.js";
import { EditorContext } from "../stores.js";
import { createViewStore } from "../view.js";
import { createFramesStore, FramesProvider, type FrameFacts } from "./facts.js";
import { FrameStatus } from "./FrameStatus.js";

const frame: Frame = { id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null };
const crashed: FrameFacts = {
  states: [],
  current: null,
  viewport: 1280,
  theme: "system",
  status: { kind: "crashed", message: "TypeError: items is undefined", source: { file: "src/InvoiceTable.tsx", line: 42 } },
  kind: "route",
};

const render = () =>
  renderToStaticMarkup(
    createElement(
      EditorContext.Provider,
      { value: { view: createViewStore() } as unknown as Parameters<typeof EditorContext.Provider>[0]["value"] },
      createElement(FramesProvider, { value: { store: createFramesStore({ frames: { s1: crashed } }) } }, createElement(FrameStatus, { frame })),
    ),
  );

let off: (() => void) | null = null;
afterEach(() => {
  off?.();
  off = null;
});

describe("crashed card's Ask to fix (FR-8)", () => {
  it("is offered while a composer is mounted to take the error", () => {
    off = onComposerAttach(() => {});
    const html = render();
    expect(html).toContain("This screen crashed");
    expect(html).toContain('data-slot="askToFix"');
    expect(html).toContain('data-slot="openFile"');
  });

  it("is left out with no composer (a viewer), and the card still says what crashed and offers Open file", () => {
    const html = render();
    expect(html).toContain("This screen crashed");
    expect(html).toContain("TypeError: items is undefined");
    expect(html).not.toContain('data-slot="askToFix"');
    expect(html).not.toContain("Ask to fix");
    expect(html).toContain('data-slot="openFile"');
  });
});
