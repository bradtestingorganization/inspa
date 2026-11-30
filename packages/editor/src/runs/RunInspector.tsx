/**
 * The run inspector (#610, E11 RN-3: "Click: inspector opens on the run (plan, leash, cost, terminal…)"; RN-11: the
 * check pass "on the run card and in the run inspector"; drawn in master doc › v2 screens › C05). Opened from a run
 * card's title or the canvas hold's chip, it takes the inspector's place on the right: the run's Plan (or its Steps as
 * they streamed), its Check pass, its Leash, and Agent and cost; Show terminal only with "I ship code" on.
 *
 * A section shows only what the run carried (`runInspector`). Esc or Close shuts it and gives focus back to whatever
 * opened it; a run that goes closes it too (the store's `remove`).
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useStore } from "zustand";
import "@inspa/kit/inspector.css";
import "@inspa/kit/islands.css";
import "@inspa/kit/runs.css";
import "./runs.css";
import { useSession, useView } from "../stores.js";
import { checkRows, checkWord, scoreText } from "./check.js";
import { runInspector } from "./inspector.js";
import { CheckRows, Mark, type RunsHost } from "./Runs.js";
import { SOLO } from "./store.js";

const STOPPABLE = new Set(["running", "waiting", "landing"]);

export function RunInspector({ host }: { host: RunsHost }) {
  const { store, commands } = host;
  const id = useStore(store, (s) => s.inspecting);
  const run = useStore(store, (s) => (s.inspecting ? s.runs.find((r) => r.id === s.inspecting) : undefined));
  const simple = useView((s) => s.depth === "simple");
  const shipCode = useView((s) => s.shipCode);
  const you = useSession((s) => s.you?.id ?? SOLO);
  const [terminal, setTerminal] = useState(false);
  const panel = useRef<HTMLElement>(null);
  // Whatever had focus when it opened (the card's title, the hold chip) gets it back on close.
  const opener = useRef<HTMLElement | null>(null);

  // It slides in from the kit's pose (`.v-insp[data-starting-style]`, IN-1 motion) before the first paint.
  useLayoutEffect(() => {
    const node = panel.current;
    if (!id || !node) return;
    node.setAttribute("data-starting-style", "");
    void node.offsetWidth;
    const raf = requestAnimationFrame(() => node.removeAttribute("data-starting-style"));
    return () => cancelAnimationFrame(raf);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && !panel.current?.contains(active) ? active : null;
    setTerminal(false);
    panel.current?.focus();
  }, [id]);

  // A run that was removed while open: forget it.
  useEffect(() => {
    if (id && !run) store.getState().inspect(null);
  }, [id, run, store]);

  if (!id || !run) return null;
  const m = runInspector(run, { simple, shipCode });
  const close = () => {
    store.getState().inspect(null);
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) back.focus();
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const mine = run.by === you;
  const canStop = STOPPABLE.has(run.state) && mine && !!commands.stop;
  const check = run.check;
  const score = check && !simple ? scoreText(check.result.score) : null;

  return (
    <aside
      ref={panel}
      className="v-insp ed-run-insp"
      data-testid="run-inspector"
      data-run={run.id}
      data-state={run.state}
      aria-label={`Inspector, run: ${run.prompt}`}
      tabIndex={-1}
      onKeyDown={onKey}
    >
      <div className="v-ih">
        <div className="t">
          <Mark run={run} />
          <span className="ed-run-insp-title" title={m.title} data-testid="run-inspector-title">
            {m.title}
          </span>
          {canStop && (
            <button type="button" className="v-act" data-testid="run-inspector-stop" onClick={() => commands.stop?.([run.id])}>
              Stop
            </button>
          )}
          <button type="button" className="v-ib ed-run-insp-close" data-testid="run-inspector-close" aria-label="Close the run" onClick={close}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        <span className="src" data-testid="run-inspector-src">
          {m.src}
        </span>
      </div>
      <div className="ed-run-insp-body">
        {m.plan && (
          <section className="v-sec" data-testid="run-inspector-plan" aria-label={m.plan.title}>
            <span className="v-sh">
              {m.plan.title}
              {m.plan.count && <span className="n">{m.plan.count}</span>}
            </span>
            <ol className="ed-run-insp-list">
              {m.plan.items.map((x, i) => (
                <li key={i}>
                  <span className="r">{i + 1}</span>
                  <span>{x}</span>
                </li>
              ))}
            </ol>
            {m.changed && (
              <div className="e ed-run-insp-changed" data-testid="run-inspector-changed">
                Changed {m.changed.join(", ")}
              </div>
            )}
          </section>
        )}
        {check && (
          <section className="v-sec" data-testid="run-inspector-check" aria-label="Check pass">
            <span className="v-sh">
              Check pass
              <span className="n">{simple ? checkWord(check) : (score ?? checkWord(check))}</span>
            </span>
            {!simple && <CheckRows rows={checkRows(check, run.file)} />}
          </section>
        )}
        {m.leash && (
          <section className="v-sec" data-testid="run-inspector-leash" aria-label="Leash">
            <span className="v-sh">Leash</span>
            <div className="e-kv">
              <span className="k">Mode</span>
              <span>{m.leash}</span>
            </div>
          </section>
        )}
        {(m.agent || m.cost || m.terminal) && (
          <section className="v-sec" data-testid="run-inspector-agent" aria-label="Agent and cost">
            <span className="v-sh">{m.cost ? "Agent and cost" : "Agent"}</span>
            <div className="e-kv">
              {m.agent && (
                <>
                  <span className="k">Agent</span>
                  <span>{m.agent}</span>
                </>
              )}
              {m.cost && (
                <>
                  <span className="k">This run</span>
                  <span className="v-cost">{m.cost}</span>
                </>
              )}
            </div>
            {m.terminal && (
              <>
                <button
                  type="button"
                  className="v-act ed-run-insp-term"
                  data-testid="run-inspector-terminal-toggle"
                  aria-expanded={terminal}
                  onClick={() => setTerminal(!terminal)}
                >
                  {terminal ? "Hide terminal" : "Show terminal"}
                </button>
                {terminal && (
                  <pre className="e ed-run-insp-pre" data-testid="run-inspector-terminal" aria-label="Terminal">
                    {(run.log ?? []).join("\n")}
                  </pre>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
