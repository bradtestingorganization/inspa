/**
 * Components on the canvas (#1377): the model behind a component node's grid. Rows come from the
 * component's variant props (./library.ts `variantControls`: union-typed props, booleans), one row
 * per value; columns are the states that apply (Default, Hover, Disabled). Each cell is the Vite
 * plugin's single harness render (./library.ts `libraryUrl`), so it is the real component, live.
 * Pure, so it is unit tested without a browser.
 */
import { type ComponentNode, componentNodeSize, type ComponentRow, MAX_COMPONENT_ROWS } from "./canvasModel.js";
import type { CatalogCallSite, CatalogComponent } from "./components.js";
import { initialProps, type LibraryProps, type LibraryState, libraryUrl, variantControls } from "./library.js";
import type { MarkBox } from "./protocol.js";

/** What a component node needs to know about its component (the catalog's entry). */
export type GridComponent = Pick<CatalogComponent, "name" | "file" | "props" | "extends">;

export interface GridColumn {
  id: LibraryState | null;
  label: string;
}

/** Elements that take `disabled`: a component whose props extend their attributes can be disabled. */
const DISABLABLE = /(Button|Input|Select|TextArea|Textarea|Fieldset|OptGroup|Option)HTMLAttributes|ComponentProps(WithoutRef|WithRef)?<\s*["'](button|input|select|textarea|fieldset)["']/;

/** Does Disabled apply? The component declares a `disabled` prop, or passes a form control's attributes through. */
export function disablable(c: Pick<CatalogComponent, "props" | "extends">): boolean {
  return c.props.some((p) => p.name === "disabled") || c.extends.some((e) => DISABLABLE.test(e));
}

/** The grid's columns: Default and Hover, and Disabled where it applies. */
export function gridColumns(c: Pick<CatalogComponent, "props" | "extends">): GridColumn[] {
  const cols: GridColumn[] = [
    { id: null, label: "Default" },
    { id: "hover", label: "Hover" },
  ];
  if (disablable(c)) cols.push({ id: "disabled", label: "Disabled" });
  return cols;
}

/**
 * The rows detected for a component: every union-typed variant prop with its values. This is
 * only a proposal: the node shows it as "detected" until the designer confirms or edits it.
 */
export function detectRows(c: Pick<CatalogComponent, "props">, sites: readonly CatalogCallSite[] = []): ComponentRow[] {
  return variantControls(c, sites)
    .filter((v) => v.kind === "choice" && v.values.length > 0)
    .map((v) => ({ prop: v.name, values: [...v.values] }));
}

/** Everything the designer can choose rows from: each choice prop's values, and each boolean prop (as `true`). */
export function rowChoices(c: Pick<CatalogComponent, "props">, sites: readonly CatalogCallSite[] = []): ComponentRow[] {
  return variantControls(c, sites)
    .filter((v) => v.name !== "disabled")
    .map((v) => ({ prop: v.name, values: v.kind === "boolean" ? ["true"] : [...v.values] }));
}

export interface GridRow {
  /** The variant prop and value of the row; both null for the single "Default" row of a component without variants. */
  prop: string | null;
  value: string | null;
  label: string;
}

/** One row per variant prop value, in order (at most `MAX_COMPONENT_ROWS`); a single Default row when there are none. */
export function gridRows(rows: readonly ComponentRow[]): GridRow[] {
  const out: GridRow[] = [];
  for (const r of rows) for (const value of r.values) out.push({ prop: r.prop, value, label: value === "true" ? r.prop : `${r.prop}: ${value}` });
  return out.length ? out.slice(0, MAX_COMPONENT_ROWS) : [{ prop: null, value: null, label: "Default" }];
}

/** The props one cell renders with: the component's starting props, with the row's variant set. */
export function cellProps(c: Pick<CatalogComponent, "props">, sites: readonly CatalogCallSite[], row: GridRow): LibraryProps {
  const props = initialProps(c, sites);
  if (row.prop !== null && row.value !== null) props[row.prop] = row.value === "true" ? true : row.value === "false" ? false : row.value;
  return props;
}

/** The harness render of one cell; null without an app URL. */
export function cellUrl(appUrl: string | null, c: GridComponent, sites: readonly CatalogCallSite[], row: GridRow, col: GridColumn): string | null {
  return libraryUrl(appUrl, c, cellProps(c, sites, row), col.id);
}

/** The rows a node shows: the ones the designer saved, else the detected ones. */
export function nodeRows(node: Pick<ComponentNode, "rows">, c: Pick<CatalogComponent, "props">, sites: readonly CatalogCallSite[] = []): { rows: ComponentRow[]; confirmed: boolean } {
  return node.rows ? { rows: node.rows, confirmed: true } : { rows: detectRows(c, sites), confirmed: false };
}

/** The card's size for these rows of this component. */
export function gridSize(rows: readonly ComponentRow[], c: Pick<CatalogComponent, "props" | "extends">): { w: number; h: number } {
  return componentNodeSize(gridRows(rows).length, gridColumns(c).length);
}

/** The size a node gets when it is dropped, before its component's details have loaded. */
export const newNodeSize = (c: Pick<CatalogComponent, "props" | "extends">): { w: number; h: number } => gridSize(detectRows(c), c);

const fileOf = (src: string) => src.replace(/:\d+(:\d+)?$/, "").replace(/\\/g, "/");
const sameFile = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

/**
 * The instances of a component among a page's stamped elements (`inspa:boxes`): elements that
 * are the root of an instance (they carry the call site, `usage`) and are defined in its file.
 */
export function instancesOf(boxes: readonly MarkBox[], c: { name: string; file: string }): MarkBox[] {
  return boxes.filter((b) => !!b.usage && b.component === c.name && sameFile(fileOf(b.src), c.file));
}

/** "On 2 screens": how many of the screens asked show at least one instance. */
export function screensWith(byScreen: Readonly<Record<string, readonly MarkBox[]>>, c: { name: string; file: string }): number {
  return Object.values(byScreen).filter((boxes) => instancesOf(boxes, c).length > 0).length;
}

/** Why a component can't be drawn here, or null. In a Next app the harness page isn't served yet (#1219). */
export function harnessNote(harness: boolean | undefined): string | null {
  return harness === false ? "Component previews are not in Next yet." : null;
}
