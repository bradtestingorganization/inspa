/**
 * The Edited data chip (DA-7; master doc › Architecture 3 · Data without a backend): when the app writes (a form creates
 * an invoice, a button deletes one) the frame answers from an in-memory copy of its fixtures, and this chip says so,
 * "Edited data · 1". Its popover has Reset data (the frame loads again on the files as they are), Save as state… (asks
 * for a name and writes the edited collections into a new state folder; it then shows in the state list) and the Slow
 * toggle (1.5 s on every request, for loading states). Nothing is on disk until Save as state.
 *
 * It uses the header's chip look (`.v-chip`, `.ed-chipbtn`) and menu (`ChipMenu`); it joins every header through
 * `registerFrameChip` at order 47, after Missing data. The host feeds `setFrameDirty` and offers `resetData`,
 * `saveDataState` and `setDataSlow`; a command it leaves out hides its row.
 */
import { useEffect, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { resultNote } from "./dataGaps.js";
import { checkStateName, editChipText, useFrameDirty, useFrameSlow } from "./dataWrites.js";
import { useFrameCommands, useFrameFacts } from "./facts.js";
import { registerFrameChip } from "./FrameHeader.js";
import { ChipMenu, Chevron, useChipMenu } from "./SizeChip.js";
import "./frame-data.css";

export function DataEditChip({ frame }: { frame: Frame }) {
  const dirty = useFrameDirty(frame.id);
  const slow = useFrameSlow(frame.id);
  const commands = useFrameCommands();
  const facts = useFrameFacts(frame.id);
  const { chip, at, toggle, close } = useChipMenu();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const text = editChipText(dirty, slow);
  useEffect(() => {
    if (naming) input.current?.focus();
  }, [naming]);
  // The menu closes when there is nothing left to show (Reset, or the page loaded again).
  useEffect(() => {
    if (!text && at) close(false);
  }, [text, at, close]);
  if (!text || !frame.src) return null;
  const { resetData, saveDataState, setDataSlow } = commands;

  const open = () => {
    setNaming(false);
    setNote(null);
    toggle();
  };
  const save = async () => {
    const wrong = checkStateName(name, facts?.states.map((s) => s.id) ?? []);
    if (wrong) return setNote(wrong);
    if (!saveDataState) return;
    setBusy(true);
    const r = await saveDataState(
      frame.id,
      name.trim(),
      dirty.files.map((f) => ({ key: f.key, body: f.body })),
    );
    setBusy(false);
    if (r.ok) {
      setNaming(false);
      setName("");
      close(true);
    } else setNote(resultNote(r));
  };

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="v-chip ed-chipbtn ed-editchip"
        aria-label={text.count === null ? text.label : `${text.label}, ${text.count} ${text.count === 1 ? "change" : "changes"}`}
        aria-haspopup="menu"
        aria-expanded={at ? true : undefined}
        data-open={at ? "" : undefined}
        data-testid="editor-frame-edited"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={open}
      >
        {text.label}
        {text.count !== null && <span className="c">{text.count}</span>}
        <Chevron />
      </button>
      {at && (
        <ChipMenu label={`${frame.name}: ${text.label}`} at={at} opener={chip.current} onClose={close} testId="editor-frame-edited-menu">
          <div className="ed-gapmenu" role="none">
            {dirty.count > 0 && (
              <p className="ed-gap-note">
                The app changed this frame's data. It lives in memory only: a reload puts it back, and nothing is written to your files unless you save it.
              </p>
            )}
            {naming ? (
              <form
                className="ed-gap-paste"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <span className="v-gh">Name the state</span>
                <input
                  ref={input}
                  className="ed-gap-input"
                  type="text"
                  aria-label="State name"
                  aria-invalid={note ? true : undefined}
                  placeholder="three-invoices"
                  spellCheck={false}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="editor-state-name"
                />
                <div className="ed-gap-actions">
                  <button type="button" className="ed-gap-btn" onClick={() => setNaming(false)}>
                    Back
                  </button>
                  <button type="submit" className="ed-gap-btn ed-gap-btn--primary" disabled={busy} data-testid="editor-state-save">
                    {busy ? "Saving…" : "Save"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="ed-gap-actions ed-gap-actions--start">
                {dirty.count > 0 && resetData && (
                  <button
                    type="button"
                    className="ed-gap-btn"
                    data-action="reset"
                    onClick={() => {
                      resetData(frame.id);
                      close(true);
                    }}
                  >
                    Reset data
                  </button>
                )}
                {dirty.count > 0 && saveDataState && (
                  <button type="button" className="ed-gap-btn" data-action="save-state" onClick={() => setNaming(true)}>
                    Save as state…
                  </button>
                )}
                {setDataSlow && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={slow}
                    className="ed-gap-btn"
                    data-action="slow"
                    onClick={() => setDataSlow(frame.id, !slow)}
                  >
                    {slow ? "Slow: on" : "Slow: off"}
                  </button>
                )}
              </div>
            )}
            {note && (
              <p className="ed-gap-note" role="alert" data-error="" data-testid="editor-edited-note">
                {note}
              </p>
            )}
          </div>
        </ChipMenu>
      )}
    </>
  );
}

registerFrameChip({ id: "data-edited", order: 47, kind: "other", Chip: DataEditChip });
