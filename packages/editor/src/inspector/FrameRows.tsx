/**
 * IN-15 Frame rows (master doc > E09 Inspector): State, Size, Theme, Height, Data fixture and Links out, read from the
 * frame facts and written through FrameCommands (the same commands the header chips call). A row whose command the host
 * leaves out is disabled.
 */
import type { Frame } from "../doc.js";
import { useAppViewports, useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { sizeRows, themeLabel, THEMES, hasThemeChip, currentRow } from "../frames/sizes.js";
import { currentState, menuStates, stateLabelOf, LIVE_STATE } from "../frames/states.js";
import { COMING_SOON } from "../frames/commands.js";
import { useDoc, useView, useViewApi } from "../stores.js";

function Row({ label, children, id }: { label: string; children: React.ReactNode; id: string }) {
  return (
    <label className="v-f" data-testid={`editor-inspector-frame-${id}`}>
      <span className="k">{label}</span>
      {children}
    </label>
  );
}

export function FrameRows({ frame }: { frame: Frame }) {
  const facts = useFrameFacts(frame.id);
  const commands = useFrameCommands();
  const viewports = useAppViewports();
  const simple = useView((s) => s.depth === "simple");
  const arrows = useDoc((s) => s.arrows);
  const frames = useDoc((s) => s.frames);
  const view = useViewApi();
  if (!facts) return null;
  const width = facts.viewport ?? frame.w;
  const rows = sizeRows(viewports, simple);
  const on = currentRow(rows, width);
  const states = menuStates(facts.states, simple);
  const cur = currentState(facts);
  const curState = facts.states.find((s) => s.id === cur);
  const out = arrows.filter((a) => a.from === frame.id);
  const nameOf = (id: string) => frames.find((f) => f.id === id)?.name ?? id;
  return (
    <div className="v-sec" data-testid="editor-inspector-frame-rows">
      <span className="v-sh">Frame</span>
      {!frame.draft && (
        <Row label={simple ? "Looks like" : "State"} id="state">
          <select
            className="val"
            aria-label={simple ? "Looks like" : "State"}
            value={cur}
            disabled={!commands.switchState}
            title={commands.switchState ? undefined : COMING_SOON}
            onChange={(e) => commands.switchState?.(frame.id, e.target.value)}
          >
            <option value={LIVE_STATE}>{simple ? "The app" : "Live app"}</option>
            {states.map((s) => (
              <option key={s.id} value={s.id}>
                {stateLabelOf(s, simple)}
              </option>
            ))}
          </select>
        </Row>
      )}
      <Row label="Size" id="size">
        <select
          className="val"
          aria-label="Size"
          value={on ?? "custom"}
          disabled={!commands.resize}
          title={commands.resize ? undefined : COMING_SOON}
          onChange={(e) => {
            const r = rows.find((x) => x.id === e.target.value);
            if (r) commands.resize?.(frame.id, r.width, frame.h);
          }}
        >
          {!on && <option value="custom">{width} px</option>}
          {rows.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
              {r.hint ? ` ${r.hint}` : ""}
            </option>
          ))}
        </select>
      </Row>
      {hasThemeChip(viewports) && !frame.draft && (
        <Row label="Theme" id="theme">
          <select
            className="val"
            aria-label="Theme"
            value={facts.theme}
            disabled={!commands.setTheme}
            title={commands.setTheme ? undefined : COMING_SOON}
            onChange={(e) => commands.setTheme?.(frame.id, e.target.value as typeof facts.theme)}
          >
            {THEMES.map((t) => (
              <option key={t.id} value={t.id}>
                {themeLabel(t.id)}
              </option>
            ))}
          </select>
        </Row>
      )}
      <Row label="Height" id="height">
        <input
          key={frame.h}
          className="val"
          type="number"
          aria-label="Height in px"
          min={120}
          defaultValue={Math.round(frame.h)}
          disabled={!commands.resize}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          onBlur={(e) => {
            const h = Math.round(Number(e.target.value));
            if (h >= 120 && h !== Math.round(frame.h)) commands.resize?.(frame.id, frame.w, h);
          }}
        />
        <span className="u">px</span>
      </Row>
      {!frame.draft && (
        <Row label="Data" id="fixture">
          <span className="val">
            {curState ? `${curState.label}${curState.count ? ` · ${curState.count}` : ""}` : "Live data"}
          </span>
        </Row>
      )}
      {out.length > 0 && (
        <div className="v-sec" data-testid="editor-inspector-frame-links">
          <span className="v-sh">
            Links out<span className="n">{out.length}</span>
          </span>
          {out.map((a, i) => (
            <button
              key={`${a.to}-${i}`}
              type="button"
              className="v-f"
              data-testid="editor-inspector-frame-link"
              onClick={() => view.getState().select(a.to)}
            >
              <span className="k">{a.text || "Link"}</span>
              <span className="val">{nameOf(a.to)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
