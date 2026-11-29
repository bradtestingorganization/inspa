/**
 * Kit Row (#221): the master doc's `i-row` (Design system › Components › Tabs and rows): a 28 px row with an icon, a
 * label and a dim trailing value ("Invoices  /invoices", "StatusPill  3 uses"). `current` is the plain fill and
 * semibold (the screen you are on); `selected` is blue, as on the canvas (blue means selected and nothing else).
 * `level` 1 and 2 indent it under its parent (the doc's `in`/`in2`). The icon is a square for a screen or an element
 * and a purple diamond (--component) for a component in the user's code; it carries its kind as its accessible name,
 * so the shape and colour are never the only cue. Hover changes the fill in the same frame and nothing on it animates.
 * Inside a kit Menu (`.ip-kit-menu`) it drops its side margin and sits on the menu's 4 px padding with 3 px corners.
 * Give it the role its list needs (treeitem, option, menuitem) and the matching aria-selected / aria-current.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";

export type RowIcon = "screen" | "element" | "component";
export type RowLevel = 0 | 1 | 2;

const ICON_NAME: Record<RowIcon, string> = { screen: "Screen", element: "Element", component: "Component" };

export interface RowProps extends Omit<ComponentPropsWithoutRef<"div">, "className" | "children"> {
  icon?: RowIcon;
  label: ReactNode;
  /** The dim trailing value: a route, a use count, a shortcut. */
  value?: ReactNode;
  /** The one you are on (the doc's `on`). */
  current?: boolean;
  /** Selected, here and on the canvas (the doc's `sel`). */
  selected?: boolean;
  /** Nesting under a parent row: 0, 1 (`in`) or 2 (`in2`). */
  level?: RowLevel;
  className?: string;
}

export function Row({ icon, label, value, current = false, selected = false, level = 0, className, ...rest }: RowProps) {
  const cls = [
    "ip-kit-row",
    current && "ip-kit-row--on",
    selected && "ip-kit-row--sel",
    level === 1 && "ip-kit-row--in",
    level === 2 && "ip-kit-row--in2",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div {...rest} className={cls}>
      {icon ? (
        <span role="img" aria-label={ICON_NAME[icon]} className={`ip-kit-row-icon ip-kit-row-icon--${icon === "component" ? "component" : "square"}`} />
      ) : null}
      <span className="ip-kit-row-label">{label}</span>
      {value != null && value !== "" ? <span className="ip-kit-row-value">{value}</span> : null}
    </div>
  );
}
