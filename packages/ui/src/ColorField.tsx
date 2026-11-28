/**
 * A colour property's picker in the Inspector: one swatch beside the value opens a popover with two tabs,
 * **Design system** (the colour tokens, searchable, by name) and **Picker** (a custom colour, off-system).
 * It replaces the wall of tiny swatches every colour field used to show. The Picker is the Ink picker (ColorPicker.tsx):
 * dragging previews through `onCustom` at most once a frame, releasing commits.
 * `field` draws the trigger as an Ink field (swatch, token name, resolved value) instead of a bare swatch.
 */
import { useId, useState } from "react";
import { Menu } from "./shell/Menu.js";
import { ColorPicker } from "./ColorPicker.js";
import { TokenValue } from "./InkSelect.js";
import type { Token } from "./tokens.js";
import "./colour-field.css";
import "./token-modes.css";

export interface ColorFieldProps {
  /** The field's label ("Background", "Text colour"). */
  label: string;
  /** The value shown now (pending change or current), any CSS colour. */
  value: string;
  /** The colour tokens to offer. */
  options: readonly Token[];
  /** The token the value is bound to, if any. */
  token: string | null | undefined;
  disabled?: boolean;
  /** Use a token. */
  onToken: (name: string) => void;
  /** Use a custom (off-system) colour: called while dragging (once a frame) and on release. */
  onCustom: (value: string) => void;
  /** Draw the trigger as a full Ink field: swatch, token name (or the raw value) and the resolved value. */
  field?: boolean;
  /** The raw value is off-system: the field shows the warn dot. */
  off?: boolean;
}

/** `#rgb`, `#rrggbb` or `rgb(…)` as `#rrggbb`; anything else falls back to black. */
export function toHex(v: string): string {
  const s = v.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{8}$/i.test(s)) return s.slice(0, 7).toLowerCase();
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s);
  if (rgb) return `#${[rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`;
  return "#000000";
}

export function ColorField({ label, value, options, token, disabled, onToken, onCustom, field, off }: ColorFieldProps) {
  const [tab, setTab] = useState<"system" | "picker">(options.length > 0 ? "system" : "picker");
  const [query, setQuery] = useState("");
  // The popover's contents are built only while it is open: a page has many colour fields, each with every token.
  const [open, setOpen] = useState(false);
  const id = useId();
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter((t) => t.name.toLowerCase().includes(q) || t.value.toLowerCase().includes(q)) : options;
  const swatch = token ? (options.find((t) => t.name === token)?.value ?? value) : value;
  const menu = (
    <Menu
      label={`${label} colour`}
      testId={`colour-${label.toLowerCase().replace(/\s+/g, "-")}`}
      triggerClass={field ? "ip-fsel-trigger" : "ip-colour-trigger"}
      plain={!field}
      disabled={disabled}
      title={token ? `${token}: ${swatch}` : value || "Pick a colour"}
      value={
        field ? (
          <TokenValue token={token} value={swatch} swatch={swatch} off={off && !token} placeholder="Pick a colour" />
        ) : (
          <span className="ip-colour-chip" style={{ background: swatch || "transparent" }} data-empty={!swatch || undefined} />
        )
      }
      onOpenChange={setOpen}
    >
      {open && (
      <div className="ip-colour-pop">
        <div className="ip-tabs ip-colour-tabs" role="tablist" aria-label={`${label} colour source`}>
          <button type="button" role="tab" className="ip-tab" id={`${id}-sys`} aria-selected={tab === "system"} aria-controls={`${id}-sys-panel`} onClick={() => setTab("system")}>
            Design system
          </button>
          <button type="button" role="tab" className="ip-tab" id={`${id}-pick`} aria-selected={tab === "picker"} aria-controls={`${id}-pick-panel`} onClick={() => setTab("picker")}>
            Picker
          </button>
        </div>
        <div role="tabpanel" id={`${id}-sys-panel`} aria-labelledby={`${id}-sys`} hidden={tab !== "system"} className="ip-colour-panel">
          {options.length === 0 ? (
            <p className="ip-colour-empty">No colour tokens in this project yet.</p>
          ) : (
            <>
              {options.length > 8 && (
                <label className="ip-field ip-field--sm ip-colour-search">
                  <span className="ip-sr-only">Search {label.toLowerCase()} tokens</span>
                  <input type="search" placeholder="Search tokens" value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
                </label>
              )}
              <div className="ip-colour-list" role="group" aria-label={`${label} tokens`}>
                {shown.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    className="ip-colour-row"
                    aria-label={`${label} ${t.name}`}
                    aria-pressed={token === t.name}
                    title={`${t.name}: ${t.value}${Object.entries(t.themes ?? {}).map(([m, v]) => ` · ${m}: ${v}`).join("")}`}
                    data-menu-close=""
                    onClick={() => onToken(t.name)}
                    disabled={disabled}
                  >
                    <span className="ip-colour-chip" style={{ background: t.value }} />
                    {/* Per mode (competitor audit #5): the token's other modes (Light | Dark), so a pick shows how it reads in each. */}
                    {Object.entries(t.themes ?? {})
                      .slice(0, 2)
                      .map(([m, v]) => (
                        <span key={m} className="ip-colour-chip ip-colour-chip--mode" data-mode={m} style={{ background: v }} />
                      ))}
                    <span className="ip-colour-name">{t.name}</span>
                    <span className="ip-colour-value">{t.value}</span>
                  </button>
                ))}
                {shown.length === 0 && <p className="ip-colour-empty">No token matches “{query}”.</p>}
              </div>
            </>
          )}
        </div>
        <div role="tabpanel" id={`${id}-pick-panel`} aria-labelledby={`${id}-pick`} hidden={tab !== "picker"} className="ip-colour-panel">
          <ColorPicker label={label} value={token ? swatch : value} disabled={disabled} onChange={onCustom} onCommit={onCustom} />
          <p className="ip-colour-note">A custom colour is off-system: it is not one of your tokens.</p>
        </div>
      </div>
      )}
    </Menu>
  );
  return field ? <span className="ip-fsel">{menu}</span> : menu;
}
