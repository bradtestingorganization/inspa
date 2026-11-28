/**
 * The Ink Menu-select (Ink design system: Field, Menu): one filled field that shows the current value and, with its
 * chevron, opens a menu of the choices. It replaces native `<select>`s and walls of token chips in the Design tab.
 *
 * - A value bound to a token shows the token: a swatch for colours, the name in mono, the resolved value in
 *   `ip-text-2` (`TokenValue`). A raw value that is off the system shows the warn dot (`.ip-off`).
 * - The menu lists the items, the current one ticked, each with its resolved value. Over 8 it has a search field;
 *   token names that share a prefix (`space-`, `tp-color-`) are grouped under it. "Custom…" ends the list where a
 *   raw value makes sense.
 * - Arrow keys move between the items, Escape closes (shell/Menu), a pick closes.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "./Icon.js";
import { Menu } from "./shell/Menu.js";
import type { Token } from "./tokens.js";
import "./ink-field.css";

export interface SelectItem {
  value: string;
  /** What the item says (a token's name, an option). */
  label: string;
  /** The resolved value, shown after the label in `ip-text-2`. */
  detail?: string;
  /** A colour to show as a swatch. */
  swatch?: string;
  /** The heading the item sits under. */
  group?: string;
  /** Show the label in mono (token names, raw values). */
  mono?: boolean;
}

export interface InkSelectProps {
  /** What the field is for ("Padding", "Overflow"); the trigger's and menu's accessible name. */
  label: string;
  /** A short label drawn inside the field (Ink: W, H, Pad). */
  inner?: string;
  items: readonly SelectItem[];
  /** The current item's value (ticked in the menu), or null. */
  value: string | null;
  /** The trigger's content; by default the current item's label, or `placeholder`. */
  display?: ReactNode;
  placeholder?: string;
  onSelect: (value: string) => void;
  /** Adds "Custom…" at the end of the menu. */
  onCustom?: () => void;
  /** Search the items (default: more than 8). */
  searchable?: boolean;
  disabled?: boolean;
  testId?: string;
  title?: string;
  className?: string;
  /** Which edge of the field the menu lines up with (`end` for fields at the panel's right edge). */
  align?: "start" | "end";
}

/** `--tp-space-gutter` → `tp-space`; a name with one segment has no prefix. */
export function prefixOf(name: string): string {
  const bare = name.replace(/^--/, "");
  const cut = bare.lastIndexOf("-");
  return cut > 0 ? bare.slice(0, cut) : "";
}

/**
 * Group items by their name's prefix when that says something: at least two groups of two or more. Singletons go
 * under "Other" (last). Otherwise the items stay as they are, ungrouped.
 */
export function groupByPrefix<T extends { label: string }>(items: readonly T[]): Array<{ group: string; items: T[] }> {
  const by = new Map<string, T[]>();
  for (const i of items) {
    const p = prefixOf(i.label);
    by.set(p, [...(by.get(p) ?? []), i]);
  }
  const real = [...by].filter(([p, list]) => p && list.length >= 2);
  if (real.length < 2) return [{ group: "", items: [...items] }];
  const rest = items.filter((i) => !real.some(([p]) => p === prefixOf(i.label)));
  return [...real.map(([group, list]) => ({ group, items: list })), ...(rest.length ? [{ group: "Other", items: rest }] : [])];
}

/** Menu items for tokens: name, resolved value, a swatch for colours, grouped by prefix. */
export function tokenItems(tokens: readonly Token[], opts: { swatch?: boolean } = {}): SelectItem[] {
  const groups = groupByPrefix(tokens.map((t) => ({ label: t.name, t })));
  return groups.flatMap(({ group, items }) =>
    items.map(({ t }) => ({ value: t.name, label: t.name, detail: t.value, mono: true, ...(opts.swatch ? { swatch: t.value } : {}), ...(group ? { group } : {}) })),
  );
}

/** A field value: the token (swatch, mono name, resolved value), or the raw value (mono, with the off-system dot). */
export function TokenValue({ token, value, swatch, off, placeholder }: { token?: string | null | undefined; value: string; swatch?: string | undefined; off?: boolean | undefined; placeholder?: string | undefined }) {
  const shown = token ? token.replace(/^--/, "") : value;
  return (
    <>
      {swatch !== undefined && <span className="ip-fsel-swatch" style={{ background: swatch || "transparent" }} aria-hidden="true" />}
      {off && <span className="ip-off" role="img" aria-label="off-system" title="Off-system: not one of your tokens" />}
      {shown ? <span className="ip-fsel-name">{shown}</span> : <span className="ip-fsel-value">{placeholder ?? "—"}</span>}
      {token && value && <span className="ip-fsel-value">{value}</span>}
    </>
  );
}

export function InkSelect({ label, inner, items, value, display, placeholder, onSelect, onCustom, searchable, disabled, testId, title, className, align }: InkSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pop = useRef<HTMLDivElement>(null);
  const search = searchable ?? items.length > 8;
  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    // Focus the search, else the ticked item, else the first.
    const el = pop.current;
    const target = el?.querySelector<HTMLElement>("input") ?? el?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? el?.querySelector<HTMLElement>(".ip-fsel-item");
    target?.focus();
  }, [open]);
  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((i) => i.label.toLowerCase().includes(q) || (i.detail ?? "").toLowerCase().includes(q)) : items;
  const current = items.find((i) => i.value === value);
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const list = [...(pop.current?.querySelectorAll<HTMLElement>(".ip-fsel-item:not(:disabled)") ?? [])];
    if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowDown" ? (at + 1) % list.length : at <= 0 ? list.length - 1 : at - 1;
    list[next]?.focus();
  };
  let lastGroup: string | undefined;
  return (
    <span className={`ip-fsel ip-fsel-select${className ? ` ${className}` : ""}`}>
      <Menu
        label={label}
        triggerClass="ip-fsel-trigger"
        closeOnSelect
        {...(align ? { align } : {})}
        disabled={disabled}
        onOpenChange={setOpen}
        {...(testId ? { testId } : {})}
        {...(title ? { title } : {})}
        value={
          <>
            {inner && <span className="ip-fsel-label" aria-hidden="true">{inner}</span>}
            {display ?? (current ? <TokenValue value={current.label} swatch={current.swatch} /> : <span className="ip-fsel-value">{placeholder ?? "—"}</span>)}
          </>
        }
      >
        {open && (
          <div ref={pop} className="ip-fsel-list" onKeyDown={move}>
            {search && (
              <label className="ip-field ip-field--sm ip-fsel-search">
                <Icon name="search" />
                <input type="search" aria-label={`Search ${label.toLowerCase()}`} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
              </label>
            )}
            {shown.map((i) => {
              const head = i.group !== lastGroup && i.group ? <div className="ip-fsel-group-label" aria-hidden="true">{i.group}</div> : null;
              lastGroup = i.group;
              return (
                <ItemRow key={i.value} head={head} item={i} on={i.value === value} disabled={disabled} onPick={() => onSelect(i.value)} />
              );
            })}
            {shown.length === 0 && <p className="ip-fsel-empty">Nothing matches “{query}”.</p>}
            {onCustom && (
              <>
                {items.length > 0 && <div className="ip-fsel-sep" role="separator" />}
                <button type="button" className="ip-fsel-item" disabled={disabled} onClick={onCustom}>
                  <span className="ip-fsel-check" aria-hidden="true" />
                  Custom…
                </button>
              </>
            )}
          </div>
        )}
      </Menu>
    </span>
  );
}

function ItemRow({ head, item, on, disabled, onPick }: { head: ReactNode; item: SelectItem; on: boolean; disabled?: boolean | undefined; onPick: () => void }) {
  return (
    <>
      {head}
      <button type="button" className="ip-fsel-item" aria-pressed={on} aria-label={item.label} title={item.detail ? `${item.label}: ${item.detail}` : item.label} disabled={disabled} onClick={onPick}>
        <span className="ip-fsel-check" aria-hidden="true">{on && <Icon name="check" />}</span>
        {item.swatch !== undefined && <span className="ip-fsel-swatch" style={{ background: item.swatch }} aria-hidden="true" />}
        <span className={item.mono ? "ip-fsel-name" : undefined}>{item.label}</span>
        {item.detail && <span className="ip-fsel-value">{item.detail}</span>}
      </button>
    </>
  );
}
