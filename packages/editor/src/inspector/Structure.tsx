/**
 * The Design tab's structure rows (#547, master doc › E09 Inspector): Replace text (an element's static text, as one
 * direct edit), Replace image (an `<img>`'s source, from the project's assets), Swap component (an instance to another
 * Library component, with what it keeps and drops shown first) and Slots (what an instance puts in its component's
 * slots: add, replace, edit text, remove, reorder). Each is one History step the daemon writes, no agent; a refusal
 * shows the daemon's words and nothing changes. The Library's lists come from the Library panel's own commands.
 */
import { useEffect, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { useOverlay, type ElementRef } from "../overlay/selection.js";
import type { LibAsset, LibComponent } from "../panels/commands.js";
import { useCommands } from "../stores.js";
import type { SlotDetail, SlotOpLite } from "./propsCommands.js";

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The Library's components, once per mount (Swap and Slots pick from them). */
function useLibrary(on: boolean): readonly LibComponent[] {
  const { panels } = useCommands();
  const [list, setList] = useState<readonly LibComponent[]>([]);
  useEffect(() => {
    if (!on || !panels?.loadComponents) return;
    let live = true;
    panels.loadComponents().then(
      (r) => live && setList(r.components),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [on, panels]);
  return list;
}

/** IN-5 Replace text: the element's static text, when the source has it as one literal. */
export function TextSection({ el, frame, onDone }: { el: ElementRef; frame: Frame | null; onDone: () => void }) {
  const { readText, editText } = useCommands();
  const [info, setInfo] = useState<{ text: string; at?: string; via?: string } | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const rev = useOverlay((s) => s.rev);
  /** The text last read; the field differs from it only while it is being typed in. */
  const read = useRef("");
  useEffect(() => {
    setInfo(null);
    setNote(null);
    setText((read.current = ""));
  }, [el.src, el.usage]);
  useEffect(() => {
    if (!readText || !editText) return;
    let live = true;
    readText({ src: el.src, ...(el.usage ? { usage: el.usage } : {}) }).then(
      (t) => {
        if (!live) return;
        if (!t.editable || t.text === undefined) return setInfo(null);
        const [was, now] = [read.current, t.text];
        read.current = now;
        setInfo({ text: now, ...(t.at ? { at: t.at } : {}), ...(t.via ? { via: t.via } : {}) });
        setText((typed) => (typed === was ? now : typed));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [readText, editText, el.src, el.usage, version, rev]);
  if (!info || !editText) return null;
  const commit = async () => {
    if (text === info.text) return;
    try {
      await editText({
        src: el.src,
        ...(el.usage ? { usage: el.usage } : {}),
        text,
        expect: info.text,
        ...(info.at ? { at: info.at } : {}),
        ...(frame?.route ? { route: frame.route } : {}),
      });
      read.current = text;
      setNote(null);
      setVersion((v) => v + 1);
      onDone();
    } catch (e) {
      setText(info.text);
      setNote(words(e));
    }
  };
  return (
    <div className="v-sec" data-testid="editor-design-text">
      <span className="v-sh">
        Text
        {info.via && <span className="n">{info.via}</span>}
      </span>
      <label className="v-f v-f--multi">
        <span className="k">Text</span>
        <input
          aria-label="Replace text"
          value={text}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") void commit();
            else if (e.key === "Escape") setText(info.text);
          }}
        />
      </label>
      {note && (
        <p className="ed-insp-note" role="status" data-testid="editor-text-note">
          {note}
        </p>
      )}
    </div>
  );
}

/** IN-5 Replace image: an `<img>`'s source from the project's assets. */
export function ImageSection({ el, onDone }: { el: ElementRef; onDone: () => void }) {
  const { panels } = useCommands();
  const [assets, setAssets] = useState<readonly LibAsset[] | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const isImg = !el.isComponent && /^(img|image)$/i.test(el.name);
  useEffect(() => {
    setOpen(false);
    setNote(null);
  }, [el.src]);
  if (!isImg || !panels?.replaceImage || !panels.loadAssets) return null;
  const show = () => {
    setOpen((o) => !o);
    if (!assets)
      void panels.loadAssets!().then(
        (r) => setAssets(r.assets),
        () => setAssets([]),
      );
  };
  const pick = async (a: LibAsset) => {
    try {
      const r = await panels.replaceImage!(el.src, a.path);
      setNote(r.message);
      setOpen(false);
      onDone();
    } catch (e) {
      setNote(words(e));
    }
  };
  return (
    <div className="v-sec ed-insp-actions" data-testid="editor-design-image">
      <button type="button" className="ip-kit-btn ip-kit-btn--sm" aria-expanded={open} data-testid="editor-image-replace" onClick={show}>
        Replace image…
      </button>
      {open && (
        <div className="ed-insp-pick" role="listbox" aria-label="Project images">
          {assets === null && <p className="ed-insp-note">Reading the assets…</p>}
          {assets?.length === 0 && <p className="ed-insp-note">No images in the assets folder.</p>}
          {assets?.map((a) => (
            <button key={a.path} type="button" role="option" aria-selected={false} className="ed-insp-pick-row" onClick={() => void pick(a)}>
              <img src={a.url} alt="" width={20} height={20} />
              <span>{a.name}</span>
            </button>
          ))}
        </div>
      )}
      {note && (
        <p className="ed-insp-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** IN-5 Swap component: the instance at its call site becomes another Library component. */
export function SwapSection({ el, frame, onDone }: { el: ElementRef; frame: Frame | null; onDone: () => void }) {
  const { planSwap, swapComponent } = useCommands();
  const [open, setOpen] = useState(false);
  const list = useLibrary(open);
  const [chosen, setChosen] = useState<LibComponent | null>(null);
  const [plan, setPlan] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const target = el.usage;
  useEffect(() => {
    setOpen(false);
    setChosen(null);
    setPlan(null);
    setNote(null);
  }, [el.src, target]);
  if (!el.isComponent || !target || !planSwap || !swapComponent) return null;
  const choose = async (c: LibComponent) => {
    setChosen(c);
    setPlan(null);
    try {
      const p = await planSwap(target, { name: c.name, file: c.file });
      setPlan(
        [
          p.kept.length ? `Keeps ${p.kept.join(", ")}.` : "",
          p.dropped.length ? `Drops ${p.dropped.join(", ")}.` : "",
          p.missing.length ? `Needs ${p.missing.join(", ")}.` : "",
          p.childrenHidden ? "It may not show the children." : "",
        ]
          .filter(Boolean)
          .join(" ") || "Nothing is lost.",
      );
    } catch (e) {
      setChosen(null);
      setNote(words(e));
    }
  };
  const apply = async () => {
    if (!chosen) return;
    try {
      const r = await swapComponent({ target, component: { name: chosen.name, file: chosen.file }, ...(frame?.route ? { route: frame.route } : {}) });
      setNote(r.message);
      setOpen(false);
      setChosen(null);
      onDone();
    } catch (e) {
      setNote(words(e));
    }
  };
  return (
    <div className="v-sec ed-insp-actions" data-testid="editor-design-swap">
      <button type="button" className="ip-kit-btn ip-kit-btn--sm" aria-expanded={open} data-testid="editor-swap" onClick={() => setOpen((o) => !o)}>
        Swap component…
      </button>
      {open && (
        <div className="ed-insp-pick" role="listbox" aria-label="Library components">
          {list
            .filter((c) => c.name !== el.name)
            .map((c) => (
              <button
                key={`${c.file}:${c.name}`}
                type="button"
                role="option"
                aria-selected={chosen?.name === c.name}
                className="ed-insp-pick-row"
                onClick={() => void choose(c)}
              >
                <span>{c.name}</span>
              </button>
            ))}
        </div>
      )}
      {chosen && plan && (
        <>
          <p className="ed-insp-note" role="status" data-testid="editor-swap-plan">
            {`Swap to <${chosen.name}>. ${plan}`}
          </p>
          <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-swap-apply" onClick={() => void apply()}>
            Swap
          </button>
        </>
      )}
      {note && (
        <p className="ed-insp-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** IN-5 Slots: what the instance puts in each slot of its component. */
export function SlotsSection({ site, route, onDone }: { site: string; route?: string; onDone: () => void }) {
  const { getSlots, editSlot } = useCommands();
  const [slots, setSlots] = useState<SlotDetail[] | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [texting, setTexting] = useState<{ slot: string; index?: number; text: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const rev = useOverlay((s) => s.rev);
  const list = useLibrary(adding !== null);
  useEffect(() => {
    if (!getSlots) return;
    let live = true;
    getSlots(site).then(
      (s) => live && setSlots(s),
      () => live && setSlots([]),
    );
    return () => {
      live = false;
    };
  }, [getSlots, site, version, rev]);
  if (!getSlots || !editSlot || !slots?.length) return null;
  const run = async (op: SlotOpLite) => {
    try {
      await editSlot({ site, op, ...(route ? { route } : {}) });
      setNote(null);
      setAdding(null);
      setTexting(null);
      setVersion((n) => n + 1);
      onDone();
    } catch (e) {
      setNote(words(e));
    }
  };
  return (
    <div className="v-sec" data-testid="editor-design-slots">
      <span className="v-sh">Slots</span>
      {slots.map((s) => (
        <div key={s.name} className="ed-insp-slot" data-testid="editor-slot" data-slot={s.name}>
          <div className="v-f v-f--ro" aria-readonly="true">
            <span className="k">{s.name}</span>
            <span className="val">{s.items.length ? `${s.items.length} ${s.items.length === 1 ? "item" : "items"}` : "Empty"}</span>
            {!s.editable && <span className="u">set in code</span>}
          </div>
          {s.editable &&
            s.items.map((it, i) => (
              <div key={i} className="ed-insp-slot-item" data-testid="editor-slot-item">
                {texting?.slot === s.name && texting.index === i ? (
                  <input
                    autoFocus
                    aria-label={`Text of item ${i + 1}`}
                    value={texting.text}
                    onChange={(e) => setTexting({ ...texting, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void run({ op: "text", slot: s.name, text: texting.text, index: i });
                      else if (e.key === "Escape") setTexting(null);
                    }}
                  />
                ) : (
                  <span className="val">{it.label}</span>
                )}
                {it.kind === "text" && (
                  <button type="button" className="ed-insp-link" onClick={() => setTexting({ slot: s.name, index: i, text: it.text ?? "" })}>
                    Edit
                  </button>
                )}
                {i > 0 && (
                  <button
                    type="button"
                    className="ed-insp-link"
                    aria-label="Move up"
                    onClick={() => void run({ op: "move", slot: s.name, index: i, to: i - 1 })}
                  >
                    ↑
                  </button>
                )}
                {i < s.items.length - 1 && (
                  <button
                    type="button"
                    className="ed-insp-link"
                    aria-label="Move down"
                    onClick={() => void run({ op: "move", slot: s.name, index: i, to: i + 1 })}
                  >
                    ↓
                  </button>
                )}
                <button type="button" className="ed-insp-link" onClick={() => void run({ op: "clear", slot: s.name, index: i })}>
                  Remove
                </button>
              </div>
            ))}
          {s.editable && (
            <div className="v-acts ed-insp-actions">
              <button
                type="button"
                className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm"
                aria-expanded={adding === s.name}
                onClick={() => setAdding(adding === s.name ? null : s.name)}
              >
                {s.items.length ? "Add component…" : "Fill with…"}
              </button>
              {s.items.length > 0 && !s.required && (
                <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={() => void run({ op: "clear", slot: s.name })}>
                  Clear
                </button>
              )}
            </div>
          )}
          {adding === s.name && (
            <div className="ed-insp-pick" role="listbox" aria-label="Library components">
              {list.map((c) => (
                <button
                  key={`${c.file}:${c.name}`}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="ed-insp-pick-row"
                  onClick={() => void run({ op: s.items.length ? "insert" : "fill", slot: s.name, component: { name: c.name, file: c.file } })}
                >
                  <span>{c.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      {note && (
        <p className="ed-insp-note" role="status" data-testid="editor-slots-note">
          {note}
        </p>
      )}
    </div>
  );
}
