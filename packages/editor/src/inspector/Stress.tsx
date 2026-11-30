/**
 * IN-15 Stress test on a frame (master doc › E09 Inspector, #428): toggles that stress the live page the way real
 * content does (Long text, RTL, Text 200%, Empty text, Long words; they combine) and the list of elements that break
 * under them. Preview only: the frame's overlay changes the DOM, never the source, and switching a mode off restores
 * the page, as does leaving the frame's inspector. Clicking a row selects that element on the frame.
 */
import { PROTOCOL_VERSION, STRESS_MODES, type StressBroken, type StressMode } from "@inspa/protocol";
import { useEffect, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";
import { iframeOf } from "./designModel.js";

export const STRESS_LABELS: Record<StressMode, string> = {
  "long-text": "Long text",
  rtl: "RTL",
  "text-200": "Text 200%",
  "empty-text": "Empty text",
  "long-words": "Long words",
};

/** `3 elements break` / `No breaks found`. */
export function stressSummary(count: number, truncated = false): string {
  if (count === 0) return "No breaks found";
  return `${count}${truncated ? "+" : ""} element${count === 1 ? "" : "s"} break${count === 1 ? "s" : ""}`;
}

/** `modes` with `mode` switched on or off, in the protocol's order. */
export function toggleStressMode(modes: readonly StressMode[], mode: StressMode): StressMode[] {
  const on = modes.includes(mode);
  return STRESS_MODES.filter((m) => (m === mode ? !on : modes.includes(m)));
}

export function StressSection({ frame }: { frame: Frame }) {
  const bridge = useRef<Bridge | null>(null);
  const [modes, setModes] = useState<StressMode[]>([]);
  const [result, setResult] = useState<{ broken: StressBroken[]; truncated: boolean } | null>(null);
  const id = frame.id;
  const src = frame.src ?? null;
  useEffect(() => {
    const origin = src ? frameOrigin(src, location.href) : null;
    if (!origin) return;
    const b = createBridge(window, () => iframeOf(id)?.contentWindow, origin);
    bridge.current = b;
    const off = b.onMessage((m) => {
      if (m.type === "inspa:stress-result") setResult(m.modes.length ? { broken: m.broken, truncated: m.truncated === true } : null);
    });
    return () => {
      off();
      // Leaving the frame puts its page back.
      b.post({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: [] });
      b.post({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });
      b.close();
      if (bridge.current === b) bridge.current = null;
    };
  }, [id, src]);
  useEffect(() => {
    setModes([]);
    setResult(null);
  }, [id]);
  if (frame.draft || !src) return null;
  const toggle = (m: StressMode) => {
    const next = toggleStressMode(modes, m);
    setModes(next);
    if (!next.length) setResult(null);
    bridge.current?.post({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: next });
  };
  const hover = (row: StressBroken | null) =>
    bridge.current?.post(
      row
        ? { type: "inspa:highlight", version: PROTOCOL_VERSION, src: row.src, component: row.component, tag: row.tag }
        : { type: "inspa:highlight", version: PROTOCOL_VERSION, src: null },
    );
  return (
    <div className="v-sec" data-testid="editor-inspector-stress">
      <span className="v-sh">
        Stress test
        {modes.length > 0 && <span className="n">{result ? stressSummary(result.broken.length, result.truncated) : "Checking…"}</span>}
      </span>
      <div className="v-acts ed-insp-actions" role="group" aria-label="Stress modes">
        {STRESS_MODES.map((m) => (
          <button
            key={m}
            type="button"
            className="ip-kit-btn ip-kit-btn--sm"
            aria-pressed={modes.includes(m)}
            data-testid={`editor-stress-${m}`}
            onClick={() => toggle(m)}
          >
            {STRESS_LABELS[m]}
          </button>
        ))}
      </div>
      {result?.broken.map((row) => (
        <button
          key={row.id}
          type="button"
          className="v-f"
          data-testid="editor-stress-row"
          onPointerEnter={() => hover(row)}
          onPointerLeave={() => hover(null)}
          onClick={() => {
            hover(null);
            bridge.current?.post({ type: "inspa:stress-select", version: PROTOCOL_VERSION, id: row.id });
          }}
        >
          <span className="k">{row.component || row.tag}</span>
          <span className="val">{row.detail}</span>
        </button>
      ))}
    </div>
  );
}
