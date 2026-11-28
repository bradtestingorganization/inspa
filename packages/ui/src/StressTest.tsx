/**
 * Stress test (#428): toggles that stress the live page the way real content does
 * (Long text, RTL, Text 200%, Empty text, Long words; they combine) and the list
 * of elements that break under them. Preview only: the overlay (overlay/stress.ts)
 * changes the DOM, never the source, and switching a mode off restores the page.
 *
 * The modes live in App (so they survive a frame reload and pause inline text
 * editing and Apply); this panel shows them, asks for nothing itself and listens
 * for `inspa:stress-result`. Clicking a row selects that element (Inspector).
 */
import { useEffect, useRef, useState } from "react";
import {
  PROTOCOL_VERSION,
  STRESS_MODES,
  STRESS_TEXT_MODES,
  isInspaMessage,
  shortLocation,
  type StressBroken,
  type StressMode,
  type UiToOverlayMessage,
} from "./protocol.js";
import type { Command } from "./commands.js";

export const STRESS_LABELS: Record<StressMode, string> = {
  "long-text": "Long text",
  rtl: "RTL",
  "text-200": "Text 200%",
  "empty-text": "Empty text",
  "long-words": "Long words",
};

export const STRESS_HINTS: Record<StressMode, string> = {
  "long-text": "Pseudo-localise visible text, about 40% longer (like a German or Finnish translation)",
  rtl: 'Right-to-left: dir="rtl" on the page',
  "text-200": "Double the root font size, like browser accessibility text zoom",
  "empty-text": "Empty every visible text (missing data, untranslated strings)",
  "long-words": "Add one unbroken 40-character word to every text",
};

/** Why inline text editing and Apply are paused (one line). */
export const STRESS_TEXT_REASON = "Stress test text is on: inline text editing and Apply are paused so pseudo-text can't be written into code.";

const REASON_LABELS: Record<StressBroken["reason"], string> = {
  clipped: "Clipped",
  overflow: "Overflows",
  spill: "Spills",
  overlap: "Overlaps",
};

/** True when one of `modes` changes the page's text. */
export function stressTextOn(modes: readonly StressMode[]): boolean {
  return modes.some((m) => STRESS_TEXT_MODES.includes(m));
}

/** `modes` with `mode` switched on or off, in `STRESS_MODES` order. */
export function toggleStressMode(modes: readonly StressMode[], mode: StressMode): StressMode[] {
  const on = modes.includes(mode);
  return STRESS_MODES.filter((m) => (m === mode ? !on : modes.includes(m)));
}

/** `3 elements break` / `No breaks found` for the panel header. */
export function stressSummary(count: number, truncated = false): string {
  if (count === 0) return "No breaks found";
  return `${count}${truncated ? "+" : ""} element${count === 1 ? "" : "s"} break${count === 1 ? "s" : ""}`;
}

/** ⌘K "Stress test: <mode>" (toggles it, opening the panel). */
export function stressCommands(opts: { enabled: boolean; modes: readonly StressMode[]; toggle: (mode: StressMode) => void }): Command[] {
  return STRESS_MODES.map((m) => ({
    id: `stress-${m}`,
    title: `Stress test: ${STRESS_LABELS[m]}${opts.modes.includes(m) ? " (turn off)" : ""}`,
    group: "Canvas",
    keywords: "stress test pseudo localise localize translation rtl accessibility zoom empty long overflow clipped break",
    disabled: !opts.enabled,
    run: () => opts.toggle(m),
  }));
}

export interface StressTestProps {
  /** Origin of the app frame (messages from anywhere else are ignored). */
  appOrigin: string | null;
  /** Post to the canvas frame the selection lives in. */
  send: (msg: UiToOverlayMessage) => void;
  /** The modes that are on. */
  modes: readonly StressMode[];
  onModes: (modes: StressMode[]) => void;
  /** A row was clicked (after it was selected on the canvas): e.g. open the Inspector. */
  onPick?: (row: StressBroken) => void;
  /** Close the panel (App turns every mode off). */
  onClose: () => void;
}

export function StressTest({ appOrigin, send, modes, onModes, onPick, onClose }: StressTestProps) {
  const [result, setResult] = useState<{ broken: StressBroken[]; truncated: boolean } | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const on = modes.length > 0;

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!appOrigin || e.origin !== appOrigin || !isInspaMessage(e.data)) return;
      const msg = e.data;
      if (msg.type === "inspa:stress-result" && Array.isArray(msg.broken)) {
        setResult(msg.modes.length ? { broken: msg.broken, truncated: msg.truncated === true } : null);
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      sendRef.current({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });
    };
  }, [appOrigin]);

  useEffect(() => {
    if (!on) setResult(null);
  }, [on]);

  const hover = (row: StressBroken | null) =>
    send(
      row
        ? { type: "inspa:highlight", version: PROTOCOL_VERSION, src: row.src, component: row.component, tag: row.tag }
        : { type: "inspa:highlight", version: PROTOCOL_VERSION, src: null },
    );
  const pick = (row: StressBroken) => {
    send({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });
    send({ type: "inspa:stress-select", version: PROTOCOL_VERSION, id: row.id });
    onPick?.(row);
  };

  return (
    <section className="ip-audit ip-stress" aria-label="Stress test" data-testid="stress-test">
      <header className="ip-audit-head">
        <strong>Stress</strong>
        <span className="ip-audit-summary" data-testid="stress-summary" role="status">
          {!on ? "Pick a stress to apply (preview only, no code changes)" : result ? stressSummary(result.broken.length, result.truncated) : "Checking…"}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close stress test" title="Close (turns every stress off)" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="ip-stress-modes" role="group" aria-label="Stress modes">
        {STRESS_MODES.map((m) => (
          <label key={m} className="ip-stress-mode" title={STRESS_HINTS[m]}>
            <input type="checkbox" checked={modes.includes(m)} onChange={() => onModes(toggleStressMode(modes, m))} data-testid={`stress-${m}`} />
            {STRESS_LABELS[m]}
          </label>
        ))}
      </div>
      {stressTextOn(modes) && (
        <p className="ip-audit-note" data-testid="stress-text-note">
          {STRESS_TEXT_REASON}
        </p>
      )}
      {on && result && result.broken.length > 0 && (
        <ul className="ip-audit-list ip-stress-list">
          {result.broken.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="ip-audit-row"
                data-testid="stress-row"
                data-src={row.usage ?? row.src}
                title={`Select ${row.component ? `<${row.component}> ` : ""}${row.usage ?? row.src}`}
                onMouseEnter={() => hover(row)}
                onMouseLeave={() => hover(null)}
                onFocus={() => hover(row)}
                onBlur={() => hover(null)}
                onClick={() => pick(row)}
              >
                <span className="ip-audit-what">
                  <span>
                    <span className={`ip-stress-reason ip-stress-${row.reason}`}>{REASON_LABELS[row.reason]}</span> {row.detail}
                  </span>
                </span>
                <span className="ip-audit-where">
                  <span>{`<${row.component || row.tag}>`}</span> <code>{shortLocation(row.usage ?? row.src)}</code>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
