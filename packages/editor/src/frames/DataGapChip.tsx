/**
 * The Missing data chip (DA-6; master doc › Architecture 3 · Data without a backend): a frame whose app asked for data
 * no fixture answers shows its real empty state, and this chip, "Missing data · 2". Its popover lists the calls; each
 * has Generate (the designer's agent writes just that fixture), Paste JSON (a person writes it) and Dismiss. A call
 * leaves the list when it is filled; the frame loads again on the new fixture. With only calls a Live URL can answer
 * (Firebase, WebSockets) the chip says "Needs a Live URL" and the popover points to Settings.
 *
 * It uses the header's chip look (`.v-chip`, `.ed-chipbtn`) and menu (`ChipMenu`); it joins every header through
 * `registerFrameChip` at order 46, after Sample. The host feeds the list (`setFrameGaps`) and offers `generateData`
 * and `saveFixture`; a command it leaves out hides its button.
 */
import { useEffect, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { useFrameCommands } from "./facts.js";
import { gapChipText, gapLabel, generatable, parsePaste, resolveGap, resultNote, useFrameGaps, type DataGap, type DataResult } from "./dataGaps.js";
import { registerFrameChip } from "./FrameHeader.js";
import { ChipMenu, Chevron, useChipMenu } from "./SizeChip.js";
import "./frame-data.css";

function PasteSheet({ gap, onBack, onSave }: { gap: DataGap; onBack: () => void; onSave: (body: unknown, status?: number) => Promise<DataResult> }) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => area.current?.focus(), []);
  const save = async () => {
    const p = parsePaste(text, status);
    if (!p.ok) return setError(p.error);
    setError(null);
    setBusy(true);
    const r = await onSave(p.body, p.status);
    setBusy(false);
    if (!r.ok) setError(resultNote(r));
  };
  return (
    <form
      className="ed-gap-paste"
      data-testid="editor-gap-paste"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <span className="v-gh">Paste JSON for {gapLabel(gap)}</span>
      <textarea
        ref={area}
        aria-label={`JSON answer for ${gapLabel(gap)}`}
        aria-invalid={error ? true : undefined}
        spellCheck={false}
        placeholder={gap.list ? '[{ "id": 1 }]' : '{ "id": 1 }'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void save();
          }
        }}
      />
      <label className="ed-gap-status">
        Status <span>(optional)</span>
        <input type="text" inputMode="numeric" placeholder="200" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" />
      </label>
      {error && (
        <p className="ed-gap-note" role="alert" data-error="">
          {error}
        </p>
      )}
      <div className="ed-gap-actions">
        <button type="button" className="ed-gap-btn" onClick={onBack}>
          Back
        </button>
        <button type="submit" className="ed-gap-btn ed-gap-btn--primary" disabled={busy} data-testid="editor-gap-save">
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

export function DataGapChip({ frame }: { frame: Frame }) {
  const gaps = useFrameGaps(frame.id);
  const commands = useFrameCommands();
  const { chip, at, toggle, close } = useChipMenu();
  const [pasting, setPasting] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const text = gapChipText(gaps);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (at && !pasting) list.current?.querySelector("button")?.focus();
  }, [at, pasting]);
  // The menu closes when the last call is filled or dismissed.
  useEffect(() => {
    if (!text && at) close(false);
  }, [text, at, close]);
  if (!text || !frame.src) return null;
  const { generateData, saveFixture } = commands;
  const pasted = gaps.find((g) => g.key === pasting);

  const generate = async (keys: string[]) => {
    if (!generateData) return;
    setBusy(keys.length === 1 ? (keys[0] ?? "all") : "all");
    setNote(null);
    const r = await generateData(frame.id, keys);
    setBusy(null);
    setNote(resultNote(r));
  };
  const openMenu = () => {
    setPasting(null);
    setNote(null);
    toggle();
  };

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="v-chip ed-chipbtn ed-gapchip"
        aria-label={text.count === null ? text.label : `${text.label}, ${text.count} ${text.count === 1 ? "call" : "calls"}`}
        aria-haspopup="menu"
        aria-expanded={at ? true : undefined}
        data-open={at ? "" : undefined}
        data-testid="editor-frame-gaps"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={openMenu}
      >
        {text.label}
        {text.count !== null && <span className="c">{text.count}</span>}
        <Chevron />
      </button>
      {at && (
        <ChipMenu label={`${frame.name}: ${text.label}`} at={at} opener={chip.current} onClose={close} testId="editor-frame-gaps-menu">
          <div className="ed-gapmenu" role="none">
            {pasted && saveFixture ? (
              <PasteSheet
                gap={pasted}
                onBack={() => setPasting(null)}
                onSave={async (body, status) => {
                  const r = await saveFixture(frame.id, pasted.key, body, status);
                  if (r.ok) {
                    resolveGap(frame.id, pasted.key);
                    setPasting(null);
                  }
                  return r;
                }}
              />
            ) : (
              <>
                <span className="v-gh">{text.needsLive ? "Only a Live URL can answer these" : "No fixture answers these calls"}</span>
                <ul ref={list} className="ed-gaplist" data-testid="editor-gap-list">
                  {gaps.map((g) => (
                    <li key={g.key} className="ed-gaprow" data-gap={g.key}>
                      <code className="ed-gapname">{gapLabel(g)}</code>
                      <span className="ed-gaprow-actions">
                        {!g.needsLive && generateData && (
                          <button type="button" className="ed-gap-btn" disabled={busy !== null} onClick={() => void generate([g.key])} data-action="generate">
                            {busy === g.key ? "Generating…" : "Generate"}
                          </button>
                        )}
                        {!g.needsLive && saveFixture && (
                          <button type="button" className="ed-gap-btn" onClick={() => setPasting(g.key)} data-action="paste">
                            Paste JSON
                          </button>
                        )}
                        <button
                          type="button"
                          className="ed-gap-btn ed-gap-btn--quiet"
                          onClick={() => resolveGap(frame.id, g.key, { dismiss: true })}
                          data-action="dismiss"
                        >
                          Dismiss
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
                {text.needsLive ? (
                  <p className="ed-gap-note">Firebase and WebSockets can't be answered from files yet. Add a Live URL in Settings under Data.</p>
                ) : (
                  <>
                    {generateData && gaps.length > 1 && (
                      <div className="ed-gap-actions">
                        <button
                          type="button"
                          className="ed-gap-btn"
                          disabled={busy !== null}
                          onClick={() => void generate(generatable(gaps))}
                          data-action="generate-all"
                        >
                          {busy === "all" ? "Generating…" : "Generate all"}
                        </button>
                      </div>
                    )}
                    <p className="ed-gap-note">Until then the frame shows these as empty. A Live URL in Settings answers them from your real API instead.</p>
                  </>
                )}
                {note && (
                  <p className="ed-gap-note" role="status" data-testid="editor-gap-note">
                    {note}
                  </p>
                )}
              </>
            )}
          </div>
        </ChipMenu>
      )}
    </>
  );
}

registerFrameChip({ id: "data-gaps", order: 46, kind: "other", Chip: DataGapChip });
