/**
 * Screen settings (#328): the menu for one canvas screen — viewport preset or custom size,
 * theme (#289), data state (#291 / #307) and branch (#386: the session or main) — and Duplicate. A panel beside the canvas (not
 * inside the zoomed layer), so it stays readable at any zoom.
 */
import { useEffect, useState } from "react";
import { dataStateOptions, SCREEN_BRANCHES, MAX_SCREEN_SIDE, MIN_SCREEN_SIDE, type Screen, type ScreenSettings, screenTitle, sizeSettings } from "./canvasModel.js";
import type { DataStates } from "./protocol.js";
import { ResolutionPicker } from "./ResolutionPicker.js";

export interface CanvasScreenSettingsProps {
  screen: Screen;
  /** Themes the app's overlay found (#289), `light` first; empty until a frame reports them. */
  themes: string[];
  /** The app's declared data states (#291), once a frame reported them. */
  dataStates: DataStates | null;
  onChange: (patch: ScreenSettings) => void;
  onDuplicate: () => void;
  onClose: () => void;
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function CanvasScreenSettings({ screen: s, themes, dataStates, onChange, onDuplicate, onClose }: CanvasScreenSettingsProps) {
  const [w, setW] = useState(String(s.w));
  const [h, setH] = useState(String(s.h));
  useEffect(() => {
    setW(String(s.w));
    setH(String(s.h));
  }, [s.w, s.h]);
  const commitSize = () => {
    const nw = Number(w);
    const nh = Number(h);
    if (!Number.isFinite(nw) || !Number.isFinite(nh) || (nw === s.w && nh === s.h)) {
      setW(String(s.w));
      setH(String(s.h));
      return;
    }
    onChange({ w: nw, h: nh });
  };
  // A saved theme the overlay hasn't reported (yet) stays choosable, so the menu never lies.
  const themeList = s.theme && !themes.includes(s.theme) ? [...themes, s.theme] : themes;
  const states = dataStateOptions(dataStates);
  if (s.dataState && !states.some((o) => o.id === s.dataState)) states.push({ id: s.dataState, label: cap(s.dataState) });

  return (
    <aside className="ip-screen-settings" aria-label="Screen settings" data-testid="screen-settings" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <header>
        <strong>{screenTitle(s)}</strong>
        <button type="button" className="ip-link-btn" aria-label="Close screen settings" onClick={onClose}>
          ×
        </button>
      </header>
      {/* Resolution presets: the device type, its preset (or Custom: the W × H below) and, for a tablet or a phone, Rotate. */}
      <div className="ip-screen-settings-res">
        <span className="ip-muted">Viewport</span>
        <ResolutionPicker label="Screen viewport" value={s} allowCustom onChange={(id) => onChange(sizeSettings(id))} />
      </div>
      <div className="ip-screen-settings-size" role="group" aria-label="Screen size">
        <label>
          W
          <input
            aria-label="Screen width"
            type="number"
            min={MIN_SCREEN_SIDE}
            max={MAX_SCREEN_SIDE}
            value={w}
            onChange={(e) => setW(e.target.value)}
            onBlur={commitSize}
            onKeyDown={(e) => e.key === "Enter" && commitSize()}
          />
        </label>
        <label>
          H
          <input
            aria-label="Screen height"
            type="number"
            min={MIN_SCREEN_SIDE}
            max={MAX_SCREEN_SIDE}
            value={h}
            onChange={(e) => setH(e.target.value)}
            onBlur={commitSize}
            onKeyDown={(e) => e.key === "Enter" && commitSize()}
          />
        </label>
      </div>
      <label>
        Theme
        <select aria-label="Screen theme" value={s.theme ?? ""} onChange={(e) => onChange({ theme: e.target.value || null })}>
          <option value="">System</option>
          {themeList.map((t) => (
            <option key={t} value={t}>
              {cap(t)}
            </option>
          ))}
        </select>
      </label>
      {!themes.length && <p className="ip-muted">No themes found in the app yet (they show once a live screen loads).</p>}
      <label>
        Data
        <select aria-label="Screen data state" value={s.dataState ?? ""} onChange={(e) => onChange({ dataState: e.target.value || null })}>
          {states.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Branch
        <select aria-label="Screen branch" value={s.branch ?? ""} onChange={(e) => onChange({ branch: e.target.value === "main" ? "main" : null })}>
          {SCREEN_BRANCHES.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </select>
      </label>
      {s.branch === "main" && <p className="ip-muted">Shows the app from the base branch (it starts the main app, as Compare with main does). Edits go to the session, not this screen.</p>}
      <button type="button" className="ip-toggle" onClick={onDuplicate}>
        Duplicate screen
      </button>
    </aside>
  );
}
