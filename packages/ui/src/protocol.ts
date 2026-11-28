/**
 * The overlay ↔ UI postMessage protocol. The message shapes and their types come from
 * `@inspa/protocol` (packages/protocol/src/overlay/), the single source of truth (#50): this
 * module re-exports those types, plus the runtime constants and helpers the UI uses, which the
 * overlay owns and runs (`@inspa/vite-plugin/protocol`, packages/vite-plugin/src/overlay/protocol/),
 * and adds the UI's own selection helpers.
 *
 * The types are type-only (`export type *`), so the UI bundle carries no zod. Tests, typecheck,
 * and `vite dev/build` resolve `@inspa/vite-plugin/protocol` to the plugin's TypeScript source
 * (see protocolAlias.ts, tsconfig.json), so a clean clone works without building the plugin first.
 */
import type { InspaElementInfo, SelectMessage } from "@inspa/protocol";
import { MAX_SELECTION } from "@inspa/vite-plugin/protocol";

export type * from "@inspa/protocol";

// Runtime values the overlay owns. A name here shadows the same name in `@inspa/protocol` (a few
// constants live in both, typed against each other), so the UI gets the overlay's value.
export {
  dataStateOf,
  FORCED_STATES,
  forwardsKey,
  HOT_UPDATE_MESSAGE,
  isAriaState,
  isInspaMessage,
  isWheelKey,
  MAX_CHECK_MARKS,
  parseDataStates,
  parseKeyPointer,
  parsePageLinks,
  parseRequestHold,
  PRESENT_QUERY,
  PROTOCOL_VERSION,
  requestHoldLabel,
  requestHoldOf,
  stateCss,
  STRESS_MODES,
  STRESS_TEXT_MODES,
  supportsState,
  TOKEN_USAGE_PROPERTIES,
  withDataState,
  withRequestHold,
} from "@inspa/vite-plugin/protocol";

/** The selection the UI keeps and sends to `POST /api/edit`. */
export type Selection = InspaElementInfo;

export function selectionFromMessage(msg: SelectMessage): Selection {
  const { type: _t, version: _v, restored: _r, nodeId: _n, multi: _m, matching: _x, ...info } = msg;
  return info;
}

/**
 * Multi-select (#257): every selected element of an `inspa:select`, oldest first
 * (the primary last). A single selection (no `multi`, e.g. an older overlay) is one.
 */
export function selectionsFromMessage(msg: SelectMessage): Selection[] {
  if (!Array.isArray(msg.multi) || msg.multi.length < 2) return [selectionFromMessage(msg)];
  return msg.multi.map(({ nodeId: _n, ...info }) => info);
}

/** Node ids of a multi-selection, for the Layers panel (empty for a single one). */
export function selectedNodeIds(msg: SelectMessage): string[] {
  if (!Array.isArray(msg.multi) || msg.multi.length < 2) return [];
  return msg.multi.map((m) => m.nodeId).filter((id): id is string => typeof id === "string");
}

/** One more element of a multi-selection edit (#257): where to edit it (its call site for an instance). */
export interface AlsoTarget {
  src: string;
  component?: string;
  usage?: string;
  props?: Selection["props"];
  /**
   * Their components (#1368, multiScope.ts): `component` means `src` is a shared component's
   * definition, edited once for every use; `uses` is how many uses that is.
   */
  scope?: EditScope;
  definition?: string;
  uses?: number;
}

/** The edit selection for a multi-selection (#257): the primary plus every other element at its own site. */
export type MultiEditSelection = EditSelection & {
  also?: AlsoTarget[];
  /** Select matching (#445): how many elements the edit covers (several may share one source location). */
  count?: number;
};

/** `{ src, component, usage? }` for an element, at its call site when it is a component instance. */
export function alsoTarget(sel: Pick<Selection, "src" | "component" | "usage"> & { props?: Selection["props"] }): AlsoTarget {
  return {
    src: sel.usage ?? sel.src,
    ...(sel.component ? { component: sel.component } : {}),
    ...(sel.usage ? { usage: sel.usage } : {}),
    ...(sel.props && Object.keys(sel.props).length ? { props: sel.props } : {}),
  };
}

/**
 * The selection `POST /api/edit` gets for several elements (#257): the primary,
 * retargeted to its instance, with the others in `also`. Each instance is edited at
 * its own call site (a multi-selection never edits a shared component's definition).
 */
export function multiTarget(all: readonly Selection[]): MultiEditSelection | null {
  const primary = all[all.length - 1];
  if (!primary) return null;
  const base = editTarget(primary, "instance");
  if (all.length < 2) return base;
  const seen = new Set([base.src]);
  const also: AlsoTarget[] = [];
  for (const s of all.slice(0, -1)) {
    const a = alsoTarget(s);
    if (seen.has(a.src)) continue;
    seen.add(a.src);
    also.push(a);
  }
  return also.length ? { ...base, also } : base;
}

/**
 * Chip text for a multi-selection (#257): `3 elements`. A Select matching result (#445),
 * whose elements all come from one source location, names it: `12 × <StatusPill>`.
 */
export function multiChipLabel(all: readonly Selection[], matched = false): string {
  const primary = all[all.length - 1];
  if (matched && primary) return `${all.length} × <${primary.component || primary.tag}>`;
  return `${all.length} element${all.length === 1 ? "" : "s"}`;
}

/** What a Select matching (#445) found, from its `inspa:select`. */
export interface MatchingResult {
  scope: "line" | "component";
  /** Matches on the page (the selection holds at most `MAX_SELECTION`). */
  total: number;
  /** `groupKey`-style key (`src|usage`) of the element it started from. */
  seed: string;
  /** `selectionSignature` of the selection it made. */
  sig: string;
}

/** Identifies a selection (#445): its elements' node ids (or sources), in order. */
export function selectionSignature(msg: SelectMessage): string {
  const all = Array.isArray(msg.multi) && msg.multi.length > 1 ? msg.multi : [msg];
  return all.map((m) => m.nodeId ?? `${m.src}|${m.usage ?? ""}`).join(",");
}

/**
 * The note under the chip after Select matching (#445), or null when it selected every match
 * and there is more than one: none found, or more than can be selected at once.
 */
export function matchingNote(m: MatchingResult | null, selected: number): string | null {
  if (!m) return null;
  const where = m.scope === "component" ? "instances of this component" : "elements from this source line";
  if (m.total <= 1) return `No other ${where} on this page.`;
  if (m.total > selected) return `Selected ${selected} of ${m.total} ${where} (at most ${MAX_SELECTION} at once).`;
  return null;
}

/** `<Button> InvoicesPage.tsx:33`: one line of the multi-selection list (the call site for an instance). */
export function multiItemLabel(sel: Selection): string {
  return `<${sel.component || sel.tag}> ${shortLocation(sel.usage ?? sel.src)}`;
}

/** Which code a shared-component selection edits (#118). */
export type EditScope = "instance" | "component";

/** What `POST /api/edit` receives: the selection retargeted to the designer's choice. */
export type EditSelection = Selection & { scope?: EditScope; definition?: string; uses?: number };

function parseSrc(src: string): Selection["source"] {
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(src.trim());
  if (!m || !m[1] || !m[2]) return null;
  return { file: m[1], line: Number(m[2]), column: m[3] ? Number(m[3]) : 1 };
}

/** `InvoicesPage.tsx:33` from `src/billing/InvoicesPage.tsx:33:13`. */
export function shortLocation(src: string): string {
  const loc = parseSrc(src);
  if (!loc) return src;
  return `${loc.file.split("/").pop()}:${loc.line}`;
}

/**
 * The selection to send for the chosen scope. Without a `usage` (not a composite
 * like `<Button>`) the selection is sent unchanged. `instance` points `src` at the
 * call site and keeps the definition in `definition`; `component` keeps `src`.
 */
export function editTarget(sel: Selection, scope: EditScope, uses?: number): EditSelection {
  if (!sel.usage) return sel;
  const extra = typeof uses === "number" ? { uses } : {};
  if (scope === "component") return { ...sel, scope, ...extra };
  return { ...sel, src: sel.usage, source: parseSrc(sel.usage), scope, definition: sel.src, ...extra };
}

/** `affects N uses` text for the component option ("shared component" when N > 1). */
export function usesLabel(uses: number | undefined): string {
  if (uses === undefined) return "";
  if (uses > 1) return `shared component, affects ${uses} uses`;
  return `affects ${uses} use${uses === 1 ? "" : "s"}`;
}

/** Chip hint after `inspa:selection-lost` (#128). */
export const SELECTION_LOST_HINT = "Selection changed after the edit, click to reselect";

/**
 * Simple's name for a selection (#31; master doc, "What each depth shows": "Outline and a plain name ("Stat card")"):
 * `StatCard` → `Stat card`, `HTMLPreview` → `HTML preview`. A plain element keeps its tag (`button`).
 */
export function plainName(component: string): string {
  const words = component
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (!words.length) return component;
  return words.map((w, i) => (i === 0 || /^[A-Z0-9]+$/.test(w) ? w : w.toLowerCase())).join(" ");
}

/**
 * A selection's name where there is no room for where it is (the top bar's breadcrumb, the omnibar's element chip,
 * the Design tab's head): `<StatCard>` (a plain element: its tag) in Pro; in Simple (no `filePaths`) the same plain
 * name `chipLabel` gives (`Stat card`), so Simple spells a selection one way everywhere.
 */
export function selectionName(sel: Pick<Selection, "component" | "tag" | "usageOf">, filePaths = true): string {
  if (!filePaths) return plainName(sel.usageOf?.component || sel.component || sel.tag);
  return sel.component ? `<${sel.component}>` : sel.tag;
}

/**
 * Chip text: `<Component> path:line` (falls back to the raw src if it didn't parse). For an element
 * with no source of its own (#1611), whose location is the usage that rendered it: `Button, used in src/App.tsx:12`.
 * Without `filePaths` (Simple, `useDepthFlags().filePaths`) it is only the plain name: `Stat card`.
 */
export function chipLabel(sel: Selection, filePaths = true): string {
  if (!filePaths) return plainName(sel.usageOf?.component || sel.component || sel.tag);
  const where = sel.source ? `${sel.source.file}:${sel.source.line}` : sel.src;
  if (sel.usageOf) return `${sel.usageOf.component}, used in ${where}`;
  return `<${sel.component}> ${where}`;
}

/**
 * #1611: for a selection that is a usage (`usageOf`), what the designer should know: where the
 * component itself is, that a change here edits this use, and the next step to change the component.
 * Null for any other selection.
 */
export function usageNote(sel: Selection): string | null {
  const of = sel.usageOf;
  if (!of) return null;
  const where = sel.source ? `${sel.source.file}:${sel.source.line}` : sel.src;
  const here = `A change here edits this use in ${where}`;
  if (of.from === "outside" && of.definedIn) {
    const sibling = of.definedIn.startsWith("../");
    return `${of.component} is defined in ${of.definedIn}, ${sibling ? "in a sibling package outside this project" : "outside this project"}. ${here}. To change ${of.component} itself, open its package in Inspa.`;
  }
  if (of.from === "package" && of.package) return `${of.component} comes from the package ${of.package}. ${here}, not the package.`;
  // #1704: written in the project, but the browser's stack does not say where, for a reason that depends on the engine.
  if (of.reason === "unread-stack") {
    const used = `${here}: where ${of.component} is used.`;
    if (of.engine === "chromium" || of.engine === "firefox") {
      const browser = of.engine === "firefox" ? "Firefox" : "Chrome";
      return `This element is written in this project, but Inspa could not prove from the stack ${browser} gave for it which line writes it. ${used} To select the element itself, add the Inspa build plugin (npx inspa init), which does not read stacks.`;
    }
    if (of.engine === "webkit") {
      return `This element is written in this project, but WebKit (the engine of Safari and of the desktop app) gave no stack frame for it, as it does for JSX a function returns, so Inspa cannot tell its line. ${used} To select the element itself, open this session in Chrome or Firefox, or add the Inspa build plugin (npx inspa init).`;
    }
    return `This element is written in this project, but the browser's stack does not say which line writes it. ${used} To select the element itself, open this session in Chrome or Firefox, or add the Inspa build plugin (npx inspa init).`;
  }
  return `Inspa cannot tell where this element itself is written (it is made in code or by a library). ${here}: where ${of.component} is used.`;
}
