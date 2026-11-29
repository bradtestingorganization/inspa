// @inspa/kit/wireframe (#569, FR-18): the wireframe kit's React components, for drafts with no design system yet
// (inspa/drafts/<slug>/A.tsx), and WIREFRAME_COMPONENTS, the manifest the Library panel (PN-5) and the agent's draft
// prompt read, and WIREFRAME_SPACING, the kit's spacing scale (#648). Plain DOM with no Base UI and no build step
// (createElement, not JSX). The look is @inspa/kit/wireframe.css: import it once in the draft. Master doc › Decisions ›
// Wireframe kit (29 Nov).
//
// Every component takes `size` ({ width, height } in px or any CSS length, or a number for the width) and an optional
// `label`; anything else (className, style, aria-*) goes to its root element.
import { createElement as h } from "react";

/** `size` as inline style: a number is a width in px; { width, height } may be numbers (px) or CSS lengths. */
function sizeStyle(size) {
  if (size == null) return {};
  if (typeof size === "number" || typeof size === "string") return { width: size };
  const out = {};
  if (size.width != null) out.width = size.width;
  if (size.height != null) out.height = size.height;
  return out;
}

const cx = (...names) => names.filter(Boolean).join(" ");

/** Split our props from the ones passed through to the root element. */
function root(props, base, extra = {}) {
  const { size, label: _label, className, style, ...rest } = props;
  return { ...rest, className: cx(base, className), style: { ...sizeStyle(size), ...extra, ...style } };
}

const bar = (width) => h("span", { className: "wf-bar", "aria-hidden": true, style: width == null ? undefined : { width } });
const labelOr = (label, width) => (label ? h("span", { className: "wf-label" }, label) : bar(width));

/** The wireframe's ground: `.wf-root`, light (white) or dark. */
export function WireframeRoot(props) {
  const { dark, children, ...rest } = props;
  return h("div", root(rest, cx("wf-root", dark && "wf-dark")), children);
}

/** WF-Box: a grey block with an optional label. */
export function WFBox(props) {
  const { children, ...rest } = props;
  return h("div", root(rest, "wf-box"), props.label ? h("span", { className: "wf-label" }, props.label) : null, children);
}

/** WF-Text: a heading bar (unless `heading` is false) and `lines` text lines (default 3); the last is 70% wide. */
export function WFText(props) {
  const { lines = 3, heading = true, ...rest } = props;
  const n = Math.max(1, Math.floor(Number(lines) || 1));
  return h(
    "div",
    root(rest, "wf-text"),
    rest.label ? h("span", { className: "wf-label" }, rest.label) : heading ? h("span", { className: "wf-heading" }) : null,
    ...Array.from({ length: n }, (_, i) => h("span", { key: i, className: "wf-line" })),
  );
}

/** WF-Button: 32 px, primary (dark grey) or secondary (outlined). */
export function WFButton(props) {
  const { variant = "primary", ...rest } = props;
  const p = root(rest, cx("wf-button", variant === "secondary" && "wf-secondary"));
  return h("button", { type: "button", ...p }, labelOr(rest.label));
}

/** WF-Input: a label line over a 32 px field with a placeholder bar; `kind` "select" adds a chevron. */
export function WFInput(props) {
  const { kind = "text", placeholder, ...rest } = props;
  return h(
    "label",
    root(rest, "wf-field"),
    labelOr(rest.label, 64),
    h("span", { className: cx("wf-input", kind === "select" && "wf-select") }, placeholder ? h("span", { className: "wf-label" }, placeholder) : bar()),
  );
}

/** WF-Input's checkbox: a 16 px square and its label; `checked` fills it. */
export function WFCheckbox(props) {
  const { checked, ...rest } = props;
  return h("span", { role: "checkbox", "aria-checked": Boolean(checked), ...root(rest, cx("wf-check", checked && "wf-checked")) }, labelOr(rest.label, 96));
}

const navItems = (items, current, widths) =>
  Array.from({ length: items }, (_, i) =>
    h("span", { key: i, className: "wf-nav-item", "aria-current": i === current ? "page" : undefined }, bar(widths[i % widths.length])),
  );

/** WF-Nav: a top bar (default) or a side nav (`side`), with `items` items (default 4) and item `current` marked. */
export function WFNav(props) {
  const { side = false, items = 4, current = 0, ...rest } = props;
  if (side)
    return h(
      "nav",
      root(rest, "wf-sidenav"),
      rest.label ? h("span", { className: "wf-label" }, rest.label) : null,
      ...navItems(items, current, [96, 72, 112, 84]),
    );
  return h(
    "nav",
    root(rest, "wf-topbar"),
    rest.label ? h("span", { className: "wf-label" }, rest.label) : h("span", { className: "wf-brand" }),
    ...navItems(items, current, [48, 56, 40, 64]),
    h("span", { className: "wf-spacer" }),
    h("span", { className: "wf-avatar" }),
  );
}

/** WF-Tabs: `items` tabs (default 3), item `current` underlined (and showing `label`, when there is one). */
export function WFTabs(props) {
  const { items = 3, current = 0, ...rest } = props;
  return h(
    "div",
    { role: "tablist", ...root(rest, "wf-tabs") },
    ...Array.from({ length: items }, (_, i) =>
      h(
        "span",
        { key: i, role: "tab", "aria-selected": i === current, className: "wf-tab", "aria-current": i === current ? "true" : undefined },
        i === current ? labelOr(rest.label, 56) : bar([56, 48, 64][i % 3]),
      ),
    ),
  );
}

/** WF-Table: a header row (its first cell shows `label`) and `rows` rows (default 5) of `columns` columns (default 4), the last a status pill. */
export function WFTable(props) {
  const { rows = 5, columns = 4, ...rest } = props;
  const cols = Math.max(1, Math.floor(Number(columns) || 1));
  const row = (head, key) =>
    h(
      "div",
      { key, role: "row", className: cx("wf-row", head && "wf-head") },
      ...Array.from({ length: cols }, (_, c) =>
        h(
          "span",
          { key: c, role: head ? "columnheader" : "cell" },
          !head && c === cols - 1 ? h("span", { className: "wf-pill" }) : head && c === 0 ? labelOr(rest.label) : bar(),
        ),
      ),
    );
  return h(
    "div",
    { role: "table", "aria-label": rest.label, ...root(rest, "wf-table", { "--wf-cols": cols }) },
    row(true, "head"),
    ...Array.from({ length: Math.max(0, Math.floor(Number(rows) || 0)) }, (_, i) => row(false, i)),
  );
}

/** WF-Image: a crossed box that keeps its aspect ratio (`ratio`, default 4 / 3). */
export function WFImage(props) {
  const { ratio = "4 / 3", ...rest } = props;
  return h("div", { role: "img", "aria-label": rest.label || "Image", ...root(rest, "wf-image", { "--wf-ratio": String(ratio) }) });
}

/** WF-Card: a hairline box around a heading and text lines (or its children). */
export function WFCard(props) {
  const { children, ...rest } = props;
  return h("div", root(rest, "wf-card"), children ?? h(WFText, { label: rest.label, lines: 2 }));
}

/** WF-Avatar: a grey circle. */
export function WFAvatar(props) {
  return h("span", { role: "img", "aria-label": props.label || "Avatar", ...root(props, "wf-avatar") });
}

/**
 * The kit's spacing scale (#648), as data: `--wf-space-1` … `--wf-space-8`, the 4 px grid of master doc ›
 * DS-Foundations › Space. wireframe.css declares the same custom properties on `:root` and `.wf-root`. A draft with no
 * design system snaps its layout's gaps and padding to these (`{ name, value }`, the shape core's spacing tokens take).
 */
export const WIREFRAME_SPACING = Object.freeze(
  [4, 8, 12, 16, 24, 32, 48, 64].map((px, i) => Object.freeze({ name: `--wf-space-${i + 1}`, value: `${px}px` })),
);

/**
 * The manifest: one entry per component, in the order the Library lists them. `example` is a JSX snippet for a draft;
 * `size` is the component's default size in px (a height of null follows its content).
 */
export const WIREFRAME_COMPONENTS = Object.freeze([
  {
    id: "WF-Box",
    name: "WFBox",
    component: WFBox,
    description: "A grey block, with an optional label.",
    example: '<WFBox size={{ width: 240, height: 120 }} label="Chart" />',
    size: { width: 240, height: 120 },
  },
  {
    id: "WF-Text",
    name: "WFText",
    component: WFText,
    description: "A heading bar and text lines; the last line stops short.",
    example: "<WFText lines={3} size={320} />",
    size: { width: 320, height: null },
  },
  {
    id: "WF-Button",
    name: "WFButton",
    component: WFButton,
    description: "A 32 px button, primary (dark grey) or secondary (outlined).",
    example: '<WFButton label="Save" /> <WFButton variant="secondary" label="Cancel" />',
    size: { width: 96, height: 32 },
  },
  {
    id: "WF-Input",
    name: "WFInput",
    component: WFInput,
    description: 'A field: a label line over a 32 px input with a placeholder bar; kind="select" adds a chevron.',
    example: '<WFInput label="Email" size={280} />',
    size: { width: 280, height: 56 },
  },
  {
    id: "WF-Checkbox",
    name: "WFCheckbox",
    component: WFCheckbox,
    description: "A checkbox and its label.",
    example: '<WFCheckbox checked label="Remember me" />',
    size: { width: 160, height: 16 },
  },
  {
    id: "WF-Nav",
    name: "WFNav",
    component: WFNav,
    description: "A top bar, or a side nav with side; one item is current.",
    example: "<WFNav items={4} current={1} />  <WFNav side items={5} />",
    size: { width: 1280, height: 48 },
  },
  {
    id: "WF-Tabs",
    name: "WFTabs",
    component: WFTabs,
    description: "A row of tabs; the current one is underlined.",
    example: "<WFTabs items={3} current={0} />",
    size: { width: 320, height: 34 },
  },
  {
    id: "WF-Table",
    name: "WFTable",
    component: WFTable,
    description: "A header row and rows of bars, with a status pill column.",
    example: "<WFTable rows={6} columns={5} />",
    size: { width: 720, height: 280 },
  },
  {
    id: "WF-Image",
    name: "WFImage",
    component: WFImage,
    description: "An image as a crossed box that keeps its aspect ratio.",
    example: '<WFImage ratio="16 / 9" size={320} />',
    size: { width: 320, height: 240 },
  },
  {
    id: "WF-Card",
    name: "WFCard",
    component: WFCard,
    description: "A hairline box around a heading and text lines, or its children.",
    example: "<WFCard size={280}><WFImage /><WFText lines={2} /></WFCard>",
    size: { width: 280, height: null },
  },
  {
    id: "WF-Avatar",
    name: "WFAvatar",
    component: WFAvatar,
    description: "A grey circle for a person.",
    example: "<WFAvatar />",
    size: { width: 32, height: 32 },
  },
]);
