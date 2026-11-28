/**
 * The Eyedropper panel (#382). While open, the canvas is in pick mode
 * (`inspa:eyedropper`, overlay side in `vite-plugin/src/overlay/eyedropper.ts`):
 * hovering any element shows its text, background and border colour, each named
 * with its token or "nearest: <token> (ΔE n)". A click picks the element; the
 * designer chooses which of its colours and which property of the current
 * selection gets it, and (off-token) the nearest token or the raw value. "Set"
 * adds it to the Inspector's pending changes, so Apply makes one code edit.
 *
 * Esc leaves pick mode without changing anything; pick mode never selects.
 * Matching is the pure `eyedropperModel.ts`.
 */
import { useEffect, useRef, useState } from "react";
import {
  COLOR_ROLES,
  ROLE_LABELS,
  defaultRole,
  matchLabel,
  matchSample,
  pickChange,
  type ColorMatch,
  type ColorRole,
} from "./eyedropperModel.js";
import { PROTOCOL_VERSION, isInspaMessage, type ColorSample, type StyleChange, type UiToOverlayMessage } from "./protocol.js";
import type { Token } from "./tokens.js";

export interface EyedropperProps {
  /** Origin of the app frame (messages from anywhere else are ignored). */
  appOrigin: string | null;
  /** Post to every canvas frame. */
  broadcast: (msg: UiToOverlayMessage) => void;
  /** The project's tokens (in the forced theme when one is, #289). */
  loadTokens: () => Promise<{ tokens: Token[] }>;
  /** The selection's label (`<Button> src/…:12`), or null when nothing is selected. */
  target: string | null;
  /** An edit is running: Set is disabled. */
  busy?: boolean;
  /** Add the picked colour as a pending Inspector change on the selection. */
  onUse: (change: StyleChange) => void;
  onClose: () => void;
}

type Load = { kind: "loading" } | { kind: "ok"; tokens: Token[] } | { kind: "error"; message: string };

function Swatch({ m }: { m: ColorMatch }) {
  return <span className="ip-eye-swatch" style={{ background: m.hex || "transparent" }} aria-hidden="true" />;
}

function Rows({ sample, tokens, testid }: { sample: ColorSample; tokens: Token[]; testid: string }) {
  const matches = matchSample(sample, tokens);
  return (
    <ul className="ip-eye-rows" data-testid={testid}>
      {COLOR_ROLES.map((role) => {
        const m = matches[role];
        return (
          <li key={role} data-role={role} data-kind={m?.kind ?? "absent"}>
            <span className="ip-eye-role">{ROLE_LABELS[role]}</span>
            {m ? (
              <>
                <Swatch m={m} />
                <code className="ip-eye-value">{m.hex || m.value}</code>
                <span className={m.kind === "token" ? "ip-eye-token" : "ip-eye-off"}>{matchLabel(m)}</span>
              </>
            ) : (
              <span className="ip-muted">no border</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Eyedropper({ appOrigin, broadcast, loadTokens, target, busy = false, onUse, onClose }: EyedropperProps) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [picking, setPicking] = useState(true);
  const [hover, setHover] = useState<ColorSample | null>(null);
  const [picked, setPicked] = useState<ColorSample | null>(null);
  const [source, setSource] = useState<ColorRole>("background");
  const [into, setInto] = useState<ColorRole>("background");
  const [raw, setRaw] = useState(false);
  const bcRef = useRef(broadcast);
  bcRef.current = broadcast;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const pickedRef = useRef<ColorSample | null>(null);
  pickedRef.current = picked;

  useEffect(() => {
    let live = true;
    loadTokens().then(
      (r) => live && setLoad({ kind: "ok", tokens: r.tokens }),
      (e: unknown) => live && setLoad({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [loadTokens]);

  // Pick mode in every frame while picking; always off when the panel closes.
  useEffect(() => {
    bcRef.current({ type: "inspa:eyedropper", version: PROTOCOL_VERSION, on: picking });
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [picking]);
  useEffect(() => () => bcRef.current({ type: "inspa:eyedropper", version: PROTOCOL_VERSION, on: false }), []);

  /** Esc: stop picking; with nothing picked yet, close the tool. */
  function cancel() {
    setPicking(false);
    setHover(null);
    if (!pickedRef.current) closeRef.current();
  }

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!appOrigin || e.origin !== appOrigin || !isInspaMessage(e.data)) return;
      const msg = e.data;
      if (msg.type === "inspa:ready" && picking) bcRef.current({ type: "inspa:eyedropper", version: PROTOCOL_VERSION, on: true });
      if (msg.type !== "inspa:eyedropper-sample") return;
      if (msg.event === "hover") setHover(msg.sample);
      else if (msg.event === "cancel") cancel();
      else if (msg.event === "pick" && msg.sample) {
        const s = msg.sample;
        setPicked(s);
        setPicking(false);
        setHover(null);
        setRaw(false);
        if (load.kind === "ok") {
          const role = defaultRole(matchSample(s, load.tokens));
          setSource(role);
          setInto(role);
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [appOrigin, picking, load]);

  const tokens = load.kind === "ok" ? load.tokens : null;
  const matches = picked && tokens ? matchSample(picked, tokens) : null;
  const chosen = matches?.[source];
  const change = chosen ? pickChange(chosen, into, raw) : null;
  const off = chosen?.kind === "nearest" || (chosen?.kind === "none" && !!chosen.hex);

  return (
    <section className="ip-eye" aria-label="Eyedropper" data-testid="eyedropper">
      <header className="ip-eye-head">
        <strong>Eyedropper</strong>
        <span className="ip-muted ip-eye-hint" data-testid="eyedropper-hint">
          {picking ? "Hover any element, click to pick its colour. Esc to stop." : picked ? `Picked ${picked.label}` : "Not picking"}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close eyedropper" onClick={onClose}>
          ×
        </button>
      </header>
      {load.kind === "error" && <p className="ip-audit-note">Couldn't load tokens: {load.message}</p>}
      {picking && tokens && (hover ? <div className="ip-eye-hover"><div className="ip-eye-label">{hover.label}</div><Rows sample={hover} tokens={tokens} testid="eyedropper-hover" /></div> : <p className="ip-muted ip-eye-pad">Point at an element on the canvas.</p>)}
      {!picking && picked && matches && (
        <div className="ip-eye-pick" data-testid="eyedropper-pick">
          <fieldset className="ip-eye-choice">
            <legend>Colour</legend>
            {COLOR_ROLES.filter((r) => matches[r]).map((r) => (
              <label key={r}>
                <input type="radio" name="ip-eye-source" checked={source === r} onChange={() => setSource(r)} />
                <Swatch m={matches[r]!} /> {ROLE_LABELS[r]} <span className={matches[r]!.kind === "token" ? "ip-eye-token" : "ip-eye-off"}>{matchLabel(matches[r]!)}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="ip-eye-choice">
            <legend>Apply to the selection's</legend>
            {COLOR_ROLES.map((r) => (
              <label key={r}>
                <input type="radio" name="ip-eye-into" checked={into === r} onChange={() => setInto(r)} /> {ROLE_LABELS[r]}
              </label>
            ))}
          </fieldset>
          {off && (
            <fieldset className="ip-eye-choice">
              <legend>Off-token colour</legend>
              {chosen?.kind === "nearest" && (
                <label>
                  <input type="radio" name="ip-eye-raw" checked={!raw} onChange={() => setRaw(false)} /> Use nearest token ({chosen.token})
                </label>
              )}
              <label>
                <input type="radio" name="ip-eye-raw" checked={raw || chosen?.kind !== "nearest"} onChange={() => setRaw(true)} /> Use raw value{" "}
                <code>{chosen?.hex}</code> <span className="ip-eye-off">off-system</span>
              </label>
            </fieldset>
          )}
          <div className="ip-eye-actions">
            <button
              type="button"
              className="ip-submit"
              data-testid="eyedropper-use"
              disabled={!target || !change || busy}
              title={target ? `Set ${change?.prop ?? ""} on ${target}` : "Select an element first"}
              onClick={() => change && onUse(change)}
            >
              {change ? `Set ${change.prop}: ${change.token ?? change.value}` : "Nothing to set"}
            </button>
            <button type="button" className="ip-link-btn" onClick={() => setPicking(true)}>
              Pick again
            </button>
          </div>
          {!target && <p className="ip-muted ip-eye-pad">Select an element to apply this colour to.</p>}
        </div>
      )}
    </section>
  );
}
