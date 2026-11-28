// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { PREVIEW_ATTRIBUTE, SRC_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { PROTOCOL_VERSION } from "../protocol.js";
import { installStylePreview } from "./style-preview.js";

let computed: Element[];
let selected: Element | null;
let previews: ReturnType<typeof installStylePreview>;

beforeEach(() => {
  document.body.innerHTML = "";
  computed = [];
  selected = null;
  const layer = document.createElement("div");
  document.body.append(layer);
  const ctx = {
    doc: document,
    layer,
    schedule: () => {},
    perfMark: () => {},
    postComputed: (el: Element) => computed.push(el),
    get selected() {
      return selected;
    },
    get extras() {
      return [];
    },
  } as unknown as OverlayContext;
  previews = installStylePreview(ctx);
});

const preview = (src: string) =>
  previews.onMessage["inspa:style-preview"]!(
    { type: "inspa:style-preview", version: PROTOCOL_VERSION, src, component: "PageHeader", tag: "h1", changes: [{ prop: "margin", value: "var(--space-1) 0px 0px" }] },
    new MessageEvent("message"),
  );

describe("dropping the Inspector's previews (#1783)", () => {
  it("the element that showed one gets its computed style read again, even after a hot update moved its stamp", () => {
    const title = document.createElement("h1");
    title.setAttribute(SRC_ATTRIBUTE, "src/layout/PageHeader.tsx:14:9");
    document.body.append(title);
    selected = title;
    preview("src/layout/PageHeader.tsx:14:9");
    expect(title.getAttribute(PREVIEW_ATTRIBUTE)).toBeTruthy();
    // An agent saved a line above it: the page shows it, and the selected title is stamped 15:9 now.
    title.setAttribute(SRC_ATTRIBUTE, "src/layout/PageHeader.tsx:15:9");
    computed = [];
    // Enter: the UI drops the previews before it sends the change (which is then refused).
    previews.dropAll();
    expect(title.hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false);
    // The Inspector learns the title's real value again, not the dropped preview's: the next nudge starts there.
    expect(computed).toEqual([title]);
  });

  it("an element that did not move is read once", () => {
    const title = document.createElement("h1");
    title.setAttribute(SRC_ATTRIBUTE, "src/A.tsx:1:1");
    document.body.append(title);
    selected = title;
    preview("src/A.tsx:1:1");
    computed = [];
    previews.dropAll();
    expect(computed).toEqual([title]);
  });
});
