/**
 * Resolution presets: where a screen's size is chosen (screen settings, the canvas's right panel, adding
 * a screen). One Ink dropdown: the trigger shows the device's icon, the preset's name and its size; the list
 * groups every preset under Desktop, Laptop, Tablet and Mobile (with a check on the current one), then Custom.
 * A tablet or a phone also gets Rotate (portrait / landscape) beside it.
 *
 * It only answers with a size choice id (canvasModel's `ScreenSizeId`); the caller turns it into a
 * screen's settings (`sizeSettings`) or keeps it as the size for a new screen.
 */
import { DEVICE_GROUPS, type DeviceGroup, deviceGroup, presetOf, presetSizeId, RESOLUTION_PRESETS, type ScreenSizeId, type ScreenViewport } from "./canvasModel.js";
import { Icon } from "./Icon.js";
import type { IconName } from "./icons.js";
import { Menu } from "./shell/Menu.js";
import "./resolution-picker.css";

export const DEVICE_ICONS: Record<DeviceGroup, IconName> = { desktop: "screen", laptop: "laptop", tablet: "tablet", mobile: "smartphone" };

export interface ResolutionPickerProps {
  /** The size now: a screen's, or the one a new screen gets. */
  value: { viewport: ScreenViewport; w: number; h: number };
  onChange: (id: ScreenSizeId) => void;
  /** The dropdown's accessible name. */
  label: string;
  /** Offer Custom (the screen keeps its size and its W × H fields take over). */
  allowCustom?: boolean;
  /** What the trigger says when the size is no preset and Custom is not offered (the editor's Fit). */
  emptyLabel?: string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

/** The device type a size reads as: its preset's, else its class's (a custom size has none). */
export function groupOfSize(v: { viewport: ScreenViewport; w: number; h: number }): DeviceGroup | null {
  const m = presetOf(v);
  if (m) return m.preset.group;
  return v.viewport === "desktop" ? "desktop" : v.viewport === "tablet" ? "tablet" : v.viewport === "phone" ? "mobile" : null;
}

const sized = (w: number, h: number, turn: boolean) => (turn ? `${h}×${w}` : `${w}×${h}`);

export function ResolutionPicker({ value, onChange, label, allowCustom, emptyLabel, disabled, className, ...rest }: ResolutionPickerProps) {
  const match = presetOf(value);
  const group = groupOfSize(value);
  const landscape = match ? match.landscape : value.viewport !== "custom" && value.viewport !== "desktop" && value.w > value.h;
  const current = match ? presetSizeId(match.preset, match.landscape) : "custom";
  const rotates = !!group && deviceGroup(group).rotates;
  const name = match ? match.preset.label : current === "custom" && !allowCustom && emptyLabel ? emptyLabel : "Custom";
  const dims = value.w > 0 && value.h > 0 ? `${value.w}×${value.h}` : "";
  return (
    <span className={`ip-res${className ? ` ${className}` : ""}`} data-value={current} data-testid={rest["data-testid"]}>
      <Menu
        label={label}
        triggerClass="ip-res-trigger"
        closeOnSelect
        disabled={disabled}
        title={`${name}${dims ? ` · ${dims}` : ""}`}
        value={
          <>
            <Icon name={group ? DEVICE_ICONS[group] : "frame"} />
            <span className="ip-res-name">{name}</span>
            {dims && <span className="ip-res-dims">{dims}</span>}
          </>
        }
      >
        <div className="ip-res-pop" role="group" aria-label={`${label} presets`}>
          {DEVICE_GROUPS.map((g) => {
            const turn = landscape && g.rotates;
            return (
              <div key={g.id} className="ip-res-section" role="group" aria-label={g.label}>
                <div className="ip-menu-label ip-res-head" aria-hidden="true">
                  <Icon name={DEVICE_ICONS[g.id]} />
                  {g.label}
                </div>
                {RESOLUTION_PRESETS.filter((p) => p.group === g.id).map((p) => {
                  const id = presetSizeId(p, turn);
                  const on = id === current;
                  return (
                    <button key={p.id} type="button" className="ip-menu-item ip-res-item" aria-label={`${p.label} ${sized(p.w, p.h, turn)}`} aria-pressed={on} data-value={id} onClick={() => onChange(id)}>
                      <span className="ip-res-check">{on && <Icon name="tick" />}</span>
                      <span className="ip-res-item-name">{p.label}</span>
                      <span className="ip-res-item-dims">{sized(p.w, p.h, turn)}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
          {allowCustom && (
            <>
              <div className="ip-menu-sep" aria-hidden="true" />
              <button type="button" className="ip-menu-item ip-res-item" aria-pressed={current === "custom"} data-value="custom" onClick={() => onChange("custom")}>
                <span className="ip-res-check">{current === "custom" && <Icon name="tick" />}</span>
                <span className="ip-res-item-name">Custom</span>
                <span className="ip-res-item-dims">{current === "custom" ? dims : "W × H"}</span>
              </button>
            </>
          )}
        </div>
      </Menu>
      {rotates && (
        <button
          type="button"
          className="ip-icon-btn ip-res-rotate"
          aria-pressed={landscape}
          aria-label={landscape ? "Rotate to portrait" : "Rotate to landscape"}
          title={landscape ? "Landscape: rotate to portrait" : "Portrait: rotate to landscape"}
          disabled={disabled || !match}
          onClick={() => match && onChange(presetSizeId(match.preset, !match.landscape))}
        >
          <Icon name="rotate" />
        </button>
      )}
    </span>
  );
}
