/**
 * Swap component (#405): the Library picker for "replace the selected element with another
 * component". It lists the Library's components (shared first, then ones used in several
 * places); the selected element's own component is disabled. Choosing one asks the server what
 * the swap does (`GET /api/swap`): which props it keeps, which it drops (the new component
 * doesn't take them), required props still to set and the import changes. **Swap** then writes
 * it as one History step, no agent; Undo restores the element and its imports.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { SwapPlan, SwapRequest, SwapResponse } from "./api.js";
import { type CatalogComponent, filterComponents } from "./components.js";
import { libraryComponents } from "./library.js";

export interface SwapPickerProps {
  /** The element to swap: its call site (`usage` for an instance, else `src`), and what it is now. */
  target: { src: string; tag: string; component?: string };
  /** The catalog (null while it loads). */
  catalog: readonly CatalogComponent[] | null;
  planSwap: (target: string, component: { name: string; file: string }) => Promise<SwapPlan>;
  swap: (req: SwapRequest) => Promise<SwapResponse>;
  route?: () => { route?: string };
  /** Another edit is running: Swap waits. */
  busy?: boolean;
  onApplied: (res: SwapResponse) => void;
  onClose: () => void;
}

type Preview = { kind: "loading" } | { kind: "ok"; plan: SwapPlan } | { kind: "error"; message: string };

/** `variant, size` / `none`. */
const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "none");

export function SwapPicker({ target, catalog, planSwap, swap, route, busy, onApplied, onClose }: SwapPickerProps) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<CatalogComponent | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const current = target.component || target.tag;

  useEffect(() => searchRef.current?.focus(), []);
  // A new selection starts over.
  useEffect(() => {
    setChosen(null);
    setPreview(null);
    setError(null);
  }, [target.src]);

  const { shared, reused } = useMemo(() => libraryComponents(filterComponents([...(catalog ?? [])], query)), [catalog, query]);

  useEffect(() => {
    if (!chosen) return;
    let live = true;
    setPreview({ kind: "loading" });
    planSwap(target.src, { name: chosen.name, file: chosen.file }).then(
      (plan) => live && setPreview({ kind: "ok", plan }),
      (e: unknown) => live && setPreview({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [chosen, target.src, planSwap]);

  const apply = async () => {
    if (!chosen || preview?.kind !== "ok" || applying || busy) return;
    setApplying(true);
    setError(null);
    try {
      const res = await swap({ target: target.src, component: { name: chosen.name, file: chosen.file }, ...(route?.() ?? {}) });
      onApplied(res);
    } catch (e) {
      setError(`Couldn't swap: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setApplying(false);
    }
  };

  const section = (title: string, items: CatalogComponent[]) =>
    items.length > 0 && (
      <li>
        <h3 className="ip-swap-h">{title}</h3>
        <ul className="ip-swap-list">
          {items.map((c) => {
            const same = c.name === current;
            return (
              <li key={`${c.file}#${c.name}`}>
                <button
                  type="button"
                  className="ip-swap-item"
                  data-testid="swap-choice"
                  aria-pressed={chosen === c}
                  disabled={same}
                  title={same ? `It already is a <${c.name}>` : `${c.file}:${c.line}`}
                  onClick={() => setChosen(c)}
                >
                  <code>{`<${c.name}>`}</code>
                  <span className="ip-swap-file">{same ? "current" : c.file}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </li>
    );

  const plan = preview?.kind === "ok" ? preview.plan : null;
  return (
    <section className="ip-audit ip-swap" aria-label="Swap component" data-testid="swap-picker">
      <header className="ip-audit-head">
        <strong>Swap component</strong>
        <span className="ip-audit-summary">
          <code>{`<${current}>`}</code> → {chosen ? <code>{`<${chosen.name}>`}</code> : "choose from the Library"}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close swap component" title="Close" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="ip-replace-form">
        <input
          ref={searchRef}
          type="search"
          className="ip-comps-search"
          placeholder="Search the library"
          aria-label="Search the library"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {catalog === null && <p className="ip-replace-done">Loading components…</p>}
      {catalog && shared.length + reused.length === 0 && <p className="ip-replace-done">No Library components{query ? ` match “${query}”` : ""}.</p>}
      <ul className="ip-audit-list ip-swap-groups">
        {section("Shared", shared)}
        {section("Used in several places", reused)}
      </ul>
      {chosen && (
        <div className="ip-swap-result" role="status" data-testid="swap-result">
          {preview?.kind === "loading" && <p>Checking…</p>}
          {preview?.kind === "error" && <p className="ip-audit-note">{preview.message}</p>}
          {plan && (
            <>
              <p>
                <code>{`<${plan.fromTag}>`}</code> → <code>{`<${plan.toTag}>`}</code> in <code>{plan.file}</code>
              </p>
              <ul className="ip-swap-facts">
                <li data-testid="swap-kept">Keeps: {list([...(plan.children ? ["children"] : []), ...plan.kept])}</li>
                <li data-testid="swap-dropped" data-dropped={plan.dropped.length || undefined}>
                  Drops: {list(plan.dropped)}
                  {plan.dropped.length > 0 && ` (<${plan.toTag}> doesn't take ${plan.dropped.length === 1 ? "it" : "them"})`}
                </li>
                {plan.missing.length > 0 && <li>Still to set (in Props): {list(plan.missing)}</li>}
                {plan.childrenHidden && <li>{`<${plan.toTag}>`} may not show children; they are kept in the code.</li>}
                {plan.importAdded && (
                  <li>
                    Adds <code>{plan.importAdded}</code>
                  </li>
                )}
                {plan.importRemoved && <li>Removes the now-unused {plan.importRemoved} import</li>}
              </ul>
            </>
          )}
          {error && <p className="ip-audit-note">{error}</p>}
          <div className="ip-swap-actions">
            <button type="button" className="ip-link-btn" onClick={() => setChosen(null)}>
              Back
            </button>
            <button type="button" className="ip-replace-apply" data-testid="swap-apply" disabled={!plan || applying || busy} onClick={() => void apply()}>
              {applying ? "Swapping…" : chosen ? `Swap to <${chosen.name}>` : "Swap"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
