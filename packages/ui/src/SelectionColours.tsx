/**
 * Selection colours (#515): an Inspector section listing every colour the selected element
 * and its descendants use (the overlay scans the page's style rules, see
 * `vite-plugin/src/overlay/selectionColours.ts`), each with its swatch, token name (raw
 * values flagged "off-token") and usage count.
 *
 * Choosing another colour token for a row previews it live inside the selection only
 * (`inspa:selection-colours` `preview`, nothing written). **Apply** rewrites every rule
 * that sets that colour for elements inside the selection (`POST /api/selection-colours`,
 * one History step, one Undo). A rule that also styles elements outside the selection is
 * only rewritten when the designer says so; by default it is skipped.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { SelectionColourRequest, SelectionColourResponse } from "./api.js";
import { PROTOCOL_VERSION, isInspaMessage, type SelectionColour, type UiToOverlayMessage } from "./protocol.js";
import { tokenKind, type Token } from "./tokens.js";
import { InkSelect, TokenValue, tokenItems } from "./InkSelect.js";

export interface SelectionColoursProps {
  /** Origin of the app frame (messages from anywhere else are ignored). */
  appOrigin: string | null;
  /** Post to the app frame. */
  send: (msg: UiToOverlayMessage) => void;
  /** Changes when the selection changes (its src), so the list is scanned again. */
  selectionKey: string;
  loadTokens: () => Promise<{ tokens: Token[] }>;
  apply: (req: SelectionColourRequest) => Promise<SelectionColourResponse>;
  route: () => { route?: string };
  busy?: boolean;
  onApplied: (res: SelectionColourResponse) => void;
}

/** Elements outside the selection that a colour's shared rules also style (summed over rules). */
export function outsideCount(c: Pick<SelectionColour, "rules">): number {
  return c.rules.reduce((n, r) => n + r.outside, 0);
}

/** The rules Apply rewrites: all of them, or only those that style nothing outside the selection. */
export function rulesToRewrite(c: Pick<SelectionColour, "rules">, includeShared: boolean): Array<{ file: string; selector: string }> {
  return c.rules.filter((r) => includeShared || r.outside === 0).map(({ file, selector }) => ({ file, selector }));
}

export function SelectionColours({ appOrigin, send, selectionKey, loadTokens, apply, route, busy = false, onApplied }: SelectionColoursProps) {
  const [colours, setColours] = useState<SelectionColour[] | null>(null);
  const [tokens, setTokens] = useState<Token[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [shared, setShared] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;

  const scan = () => sendRef.current({ type: "inspa:selection-colours", version: PROTOCOL_VERSION, scan: true });
  const clearPreview = () => sendRef.current({ type: "inspa:selection-colours", version: PROTOCOL_VERSION, preview: null });

  useEffect(() => {
    let live = true;
    loadTokens().then(
      (r) => live && setTokens(r.tokens.filter((t) => tokenKind(t) === "color")),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loadTokens]);

  // Scan on every new selection; drop the preview when the selection changes or the section goes.
  useEffect(() => {
    setColours(null);
    setOpen(null);
    setTo("");
    setError(null);
    scan();
    return () => clearPreview();
  }, [selectionKey]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!appOrigin || e.origin !== appOrigin || !isInspaMessage(e.data)) return;
      if (e.data.type === "inspa:ready") scan(); // hot reload: the rules may have changed
      else if (e.data.type === "inspa:selection-colours-result") setColours(e.data.colours);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [appOrigin]);

  const current = useMemo(() => colours?.find((c) => c.colour === open) ?? null, [colours, open]);

  function toggle(c: SelectionColour) {
    clearPreview();
    setError(null);
    setTo("");
    setShared(false);
    setOpen(open === c.colour ? null : c.colour);
  }

  function choose(name: string) {
    setTo(name);
    if (!current) return;
    if (name) send({ type: "inspa:selection-colours", version: PROTOCOL_VERSION, preview: { from: current.colour, to: name } });
    else clearPreview();
  }

  async function doApply() {
    if (!current || !to) return;
    const rules = rulesToRewrite(current, shared);
    if (!rules.length) return;
    setWorking(true);
    setError(null);
    try {
      const res = await apply({ from: current.colour, to, rules, ...route() });
      clearPreview();
      setOpen(null);
      setTo("");
      onApplied(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="ip-insp-group ip-colours" data-testid="selection-colours">
      <h3>Selection colours</h3>
      {colours === null ? (
        <p className="ip-muted">Reading colours…</p>
      ) : !colours.length ? (
        <p className="ip-muted">No colours set by this element's style rules or its children's.</p>
      ) : (
        <ul className="ip-colours-list">
          {colours.map((c) => {
            const out = outsideCount(c);
            const isOpen = open === c.colour;
            return (
              <li key={c.colour} data-colour={c.colour} data-kind={c.kind}>
                <button type="button" className="ip-colours-row" aria-expanded={isOpen} onClick={() => toggle(c)} disabled={busy || working}>
                  <span className="ip-eye-swatch" style={{ background: c.value || "transparent" }} aria-hidden="true" />
                  <code className="ip-colours-name">{c.colour}</code>
                  {c.kind === "raw" && <span className="ip-eye-off">off-token</span>}
                  <span className="ip-colours-count">
                    {c.count} use{c.count === 1 ? "" : "s"}
                  </span>
                </button>
                {out > 0 && (
                  <p className="ip-colours-shared" data-testid="colours-shared">
                    also used by {out} element{out === 1 ? "" : "s"} outside
                  </p>
                )}
                {isOpen && (
                  <div className="ip-colours-edit">
                    <div className="ip-colours-to">
                      <span>Change to</span>
                      <InkSelect
                        label="Change to"
                        items={tokenItems(tokens.filter((t) => t.name !== c.colour), { swatch: true })}
                        value={to || null}
                        display={to ? <TokenValue token={to} value={tokens.find((t) => t.name === to)?.value ?? ""} swatch={tokens.find((t) => t.name === to)?.value ?? ""} /> : undefined}
                        placeholder="Choose a colour token…"
                        onSelect={choose}
                        disabled={busy || working}
                        testId="colours-change-to"
                      />
                    </div>
                    {out > 0 && (
                      <fieldset className="ip-colours-choice">
                        <legend>Rules shared with elements outside the selection</legend>
                        <label>
                          <input type="radio" name="ip-colours-shared" checked={!shared} onChange={() => setShared(false)} /> Skip them
                        </label>
                        <label>
                          <input type="radio" name="ip-colours-shared" checked={shared} onChange={() => setShared(true)} /> Rewrite them too
                        </label>
                      </fieldset>
                    )}
                    {to && !rulesToRewrite(c, shared).length && <p className="ip-muted">Every rule here is shared: choose "Rewrite them too" to apply.</p>}
                    {error && (
                      <p className="ip-colours-error" role="alert">
                        {error}
                      </p>
                    )}
                    <div className="ip-colours-actions">
                      <button type="button" className="ip-cancel" onClick={() => toggle(c)} disabled={working}>
                        Cancel
                      </button>
                      <button type="button" className="ip-submit" onClick={() => void doApply()} disabled={!to || busy || working || !rulesToRewrite(c, shared).length}>
                        {working ? "Applying…" : "Apply"}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
