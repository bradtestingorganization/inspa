/**
 * The keyboard shortcuts sheet (E12 sheets, V3-04 › Shortcut sheet): "?" opens it, grouped by the region the keys
 * work in, the group for the region that had focus first, with a filter field at the top that takes focus. Esc closes
 * it and focus goes back where it was (Sheets.tsx). Settings › Keyboard shortcuts shows the same list, unfiltered.
 * Windows and Linux: ⌘ is Ctrl, ⌥ is Alt.
 */
import { prefersReducedMotion, settleMs, springLinear, springs } from "@inspa/kit/motion";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { SHORTCUT_GROUPS } from "../keys.js";
import type { Region } from "../focus.js";
import { SearchGlyph } from "../panels/icons.js";
import { regionOf } from "../regions.js";
import { Sheet } from "./Sheet.js";

const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const show = (k: string) => (mac ? k : k.replace("⌘", "Ctrl+").replace("⌥", "Alt+").replace("⇧", "Shift+"));

/** The groups in sheet order: `first`'s region first (stable otherwise), rows matching `filter` only, empty groups left out. */
export function shortcutGroups(first: Region | null = null, filter = "") {
  const q = filter.trim().toLowerCase();
  const groups = first ? [...SHORTCUT_GROUPS].sort((a, b) => Number(b.region === first) - Number(a.region === first)) : [...SHORTCUT_GROUPS];
  return groups
    .map((g) => ({ ...g, rows: q ? g.rows.filter((r) => r.label.toLowerCase().includes(q) || r.keys.some((k) => k.toLowerCase() === q)) : g.rows }))
    .filter((g) => g.rows.length > 0);
}

export function ShortcutList({ first = null, filter = "" }: { first?: Region | null; filter?: string }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || prefersReducedMotion()) return;
    const sections = el.querySelectorAll<HTMLElement>(".ed-set-sec");
    sections.forEach((sec, idx) => {
      sec.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: settleMs(springs.snap),
        easing: springLinear(springs.snap),
        delay: idx * 24,
        fill: "backwards",
      });
    });
  }, []);
  return (
    <div ref={root} className="ed-keys" data-testid="editor-shortcuts">
      {shortcutGroups(first, filter).map((g, idx) => (
        <section
          key={g.title}
          className="ed-set-sec"
          aria-label={g.title}
          data-group-region={g.region}
          style={{ ["--stagger-i" as string]: idx } as CSSProperties}
        >
          <h3 className="ed-set-h">{g.title}</h3>
          <dl className="ed-set-keys">
            {g.rows.map((r) => (
              <div key={r.label} className="ed-set-row">
                <dt className="ed-set-n">{r.label}</dt>
                <dd>
                  {r.keys.map((k, i) =>
                    k === "to" ? (
                      <span key={i} className="ed-quiet">
                        {" "}
                        to{" "}
                      </span>
                    ) : (
                      <kbd key={i} className="ed-kbd">
                        {show(k)}
                      </kbd>
                    ),
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

export function ShortcutsSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  // The region that had focus when "?" was pressed, read before the sheet takes focus.
  const [first] = useState<Region | null>(() => (typeof document === "undefined" ? null : regionOf(document.activeElement)));
  const [filter, setFilter] = useState("");
  return (
    <Sheet size="md" title="Keyboard shortcuts" onClose={onClose} closing={closing} testId="editor-shortcuts-sheet">
      <label className="v-search ed-keys-filter">
        <SearchGlyph />
        <input
          type="search"
          value={filter}
          placeholder="Filter shortcuts"
          aria-label="Filter shortcuts"
          autoComplete="off"
          spellCheck={false}
          data-testid="editor-shortcuts-filter"
          onChange={(e) => setFilter(e.target.value)}
        />
      </label>
      <ShortcutList first={first} filter={filter} />
    </Sheet>
  );
}
