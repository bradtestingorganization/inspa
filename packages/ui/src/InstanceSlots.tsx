/**
 * Slots (competitor audit gap #2, like Figma's and Webflow's slots): the Design tab's group for
 * what the selected instance puts in its component's slots, its `children` and the props typed as
 * JSX (`ReactNode`, `JSX.Element`, `*Slot`, render props). Each slot is a row with its current
 * content, in order: component names, text, or code.
 *
 * - **Fill / Add** opens a Library picker filtered to the components that fit the slot; choosing
 *   one writes `<Component />` with its required props defaulted (and its import).
 * - **Replace** an item the same way, **Edit text** of a text item (or set the slot to text),
 *   **Remove** an item, **Clear** the slot, **Move up / down** to reorder.
 * - **Select** selects the item's element on the canvas; hovering a slot or an item outlines it there.
 *
 * Every edit is one deterministic code edit (`POST /api/slot-edit`), one undoable History step with
 * its diff, no agent. A slot written as code (a render function, `{items.map(…)}`) goes to the
 * agent with a precise instruction instead.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type InspaApi, type InstanceSlots as SlotsInfo, type SlotEditResponse, type SlotInfo, type SlotOp } from "./api.js";
import { type CatalogComponent, filterComponents } from "./components.js";
import { Menu, type MenuEntry } from "./kit/index.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";
import "./instance-slots.css";
import { type SlotAgentAction, slotAgentPrompt, slotFits, slotItemLabel, slotNeedsAgent, slotSummary } from "./slotsModel.js";

export interface InstanceSlotsProps {
  /** The instance's call site (`file:line:col`, the selection's `usage`). */
  site: string;
  /** The instance's component, e.g. `Card`. */
  component: string;
  readSlots: (src: string) => Promise<SlotsInfo>;
  editSlot: (req: { src: string; op: SlotOp; route?: string }) => Promise<SlotEditResponse>;
  /** The Library (for Fill / Replace). */
  loadCatalog?: () => Promise<CatalogComponent[]>;
  route?: () => { route?: string };
  /** Bump to re-read (after an edit, undo or hot reload). */
  version?: string | number;
  /** Another edit is running. */
  busy?: boolean;
  /** An edit landed: show it like any other (the diff, History, Undo). */
  onApplied: (res: SlotEditResponse) => void;
  /** Select an item's element on the canvas (`inspa:select-src`). */
  onSelect?: (src: string) => void;
  /** Outline an element on the canvas without selecting it (`inspa:highlight`); null clears. */
  onHighlight?: (src: string | null) => void;
  /** Hand a change Inspa can't write in place to the agent. */
  onAskAgent?: (prompt: string) => void;
}

/**
 * The Slots group wired to the API and the canvas, for the right panel: renders nothing unless
 * the server serves slots (`readSlots` / `editSlot`).
 */
export function InstanceSlotsFor({
  api,
  send,
  ...rest
}: Omit<InstanceSlotsProps, "readSlots" | "editSlot" | "loadCatalog" | "onHighlight"> & {
  api: Pick<InspaApi, "readSlots" | "editSlot" | "getComponents">;
  send: (msg: UiToOverlayMessage) => void;
}) {
  const readSlots = useMemo(() => (src: string) => api.readSlots!(src), [api]);
  const editSlot = useMemo(() => (req: { src: string; op: SlotOp; route?: string }) => api.editSlot!(req), [api]);
  const loadCatalog = useMemo(() => (api.getComponents ? () => api.getComponents!() : undefined), [api]);
  const sendRef = useRef(send);
  sendRef.current = send;
  const onHighlight = useCallback((src: string | null) => sendRef.current({ type: "inspa:highlight", version: PROTOCOL_VERSION, src }), []);
  if (!api.readSlots || !api.editSlot) return null;
  return <InstanceSlots {...rest} readSlots={readSlots} editSlot={editSlot} {...(loadCatalog ? { loadCatalog } : {})} onHighlight={onHighlight} />;
}

type Load = { kind: "loading" } | { kind: "ok"; info: SlotsInfo } | { kind: "error"; message: string };
type Picking = { slot: string; mode: "fill" | "insert" | "replace"; index?: number };
type Texting = { slot: string; index?: number; draft: string };

export function InstanceSlots(p: InstanceSlotsProps) {
  const { site, component, readSlots, editSlot, loadCatalog, version = 0, busy = false, onHighlight } = p;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [catalog, setCatalog] = useState<CatalogComponent[] | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [texting, setTexting] = useState<Texting | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    readSlots(site).then(
      (info) => live && setLoad({ kind: "ok", info }),
      (e: unknown) => live && setLoad({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [site, readSlots, version]);

  useEffect(() => {
    setPicking(null);
    setTexting(null);
    setNote(null);
  }, [site]);

  // The outline goes when the section does.
  useEffect(() => () => onHighlight?.(null), [onHighlight]);

  useEffect(() => {
    if (!picking || catalog || !loadCatalog) return;
    let live = true;
    loadCatalog().then(
      (c) => live && setCatalog(c),
      () => live && setCatalog([]),
    );
    return () => {
      live = false;
    };
  }, [picking, catalog, loadCatalog]);

  const tag = load.kind === "ok" ? load.info.tag : component;

  const agent = (slot: SlotInfo, action: SlotAgentAction): boolean => {
    if (!p.onAskAgent) {
      setNote(`<${tag}>'s ${slot.name} is code Inspa can't rewrite in place. Use the prompt.`);
      return false;
    }
    p.onAskAgent(slotAgentPrompt(tag, site, slot, action));
    return true;
  };

  /** Run one edit; on a refusal the agent can do, hand it `fallback`. */
  const run = async (slot: SlotInfo, op: SlotOp, fallback?: SlotAgentAction) => {
    if (saving || busy) return;
    setSaving(true);
    setNote(null);
    try {
      const res = await editSlot({ src: site, op, ...(p.route?.() ?? {}) });
      setPicking(null);
      setTexting(null);
      if (res.missing.length) setNote(`Set ${res.missing.join(", ")} in Props: it has no default.`);
      p.onApplied(res);
    } catch (e) {
      const reason = e instanceof ApiError ? e.reason : undefined;
      if (fallback && slotNeedsAgent(reason) && agent(slot, fallback)) {
        setPicking(null);
        setTexting(null);
      } else if (reason !== "unchanged") setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const choose = (slot: SlotInfo, pick: Picking, c: CatalogComponent) => {
    const comp = { name: c.name, file: c.file };
    const fallback: SlotAgentAction = pick.mode === "replace" ? { kind: "replace", index: pick.index ?? 0, component: comp } : { kind: pick.mode, component: comp };
    if (!slot.editable) {
      if (agent(slot, fallback)) setPicking(null);
      return;
    }
    const op: SlotOp = pick.mode === "replace" ? { op: "replace", slot: slot.name, index: pick.index ?? 0, component: comp } : { op: pick.mode, slot: slot.name, component: comp };
    void run(slot, op, fallback);
  };

  const commitText = (slot: SlotInfo, t: Texting) => {
    const fallback: SlotAgentAction = { kind: "text", text: t.draft, ...(t.index !== undefined ? { index: t.index } : {}) };
    if (!slot.editable) {
      if (agent(slot, fallback)) setTexting(null);
      return;
    }
    void run(slot, { op: "text", slot: slot.name, text: t.draft, ...(t.index !== undefined ? { index: t.index } : {}) }, fallback);
  };

  const disabled = busy || saving;
  if (load.kind === "ok" && load.info.slots.length === 0) return null;
  return (
    <section className="ip-props ip-slots" data-testid="instance-slots" aria-label="Slots">
      <h3 className="ip-props-title">Slots</h3>
      {load.kind === "loading" ? (
        <p className="ip-muted">Reading slots…</p>
      ) : load.kind === "error" ? (
        <p className="ip-props-error" role="alert">
          Couldn't read this instance's slots: {load.message}
        </p>
      ) : (
        <div className="ip-slots-list">
          {load.info.slots.map((slot) => (
            <SlotRow
              key={slot.name}
              slot={slot}
              disabled={disabled}
              picking={picking?.slot === slot.name ? picking : null}
              texting={texting?.slot === slot.name ? texting : null}
              catalog={catalog}
              own={component}
              onPick={setPicking}
              onChoose={(pick, c) => choose(slot, pick, c)}
              onText={setTexting}
              onCommitText={(t) => commitText(slot, t)}
              onOp={(op) => void run(slot, op)}
              onSelect={p.onSelect}
              onHighlight={onHighlight}
            />
          ))}
        </div>
      )}
      {note && (
        <p className="ip-props-note ip-slots-note" role="status">
          {note}
        </p>
      )}
    </section>
  );
}

function SlotRow({
  slot,
  disabled,
  picking,
  texting,
  catalog,
  own,
  onPick,
  onChoose,
  onText,
  onCommitText,
  onOp,
  onSelect,
  onHighlight,
}: {
  slot: SlotInfo;
  disabled: boolean;
  picking: Picking | null;
  texting: Texting | null;
  catalog: CatalogComponent[] | null;
  own: string;
  onPick: (p: Picking | null) => void;
  onChoose: (p: Picking, c: CatalogComponent) => void;
  onText: (t: Texting | null) => void;
  onCommitText: (t: Texting) => void;
  onOp: (op: SlotOp) => void;
  onSelect: ((src: string) => void) | undefined;
  onHighlight: ((src: string | null) => void) | undefined;
}) {
  const n = slot.items.length;
  const firstSrc = slot.items.find((i) => i.src)?.src ?? null;
  const onlyText = n === 1 && slot.items[0]!.kind === "text";
  const title = [slot.type, slot.description, slot.required ? "required" : ""].filter(Boolean).join(" · ");
  const slotMenu: MenuEntry[] = [
    { label: n === 0 ? "Fill…" : "Replace all…", onSelect: () => onPick({ slot: slot.name, mode: "fill" }), disabled },
    ...(n > 0 && slot.written !== "code" ? [{ label: "Add…", onSelect: () => onPick({ slot: slot.name, mode: "insert" }), disabled }] : []),
    { label: n === 0 ? "Text…" : "Set to text…", onSelect: () => onText({ slot: slot.name, draft: onlyText ? (slot.items[0]!.text ?? "") : "" }), disabled },
    { separator: true },
    {
      label: slot.required ? "Clear (required)" : "Clear",
      onSelect: () => onOp({ op: "clear", slot: slot.name }),
      disabled: disabled || n === 0 || slot.required,
      danger: true,
    },
  ];
  return (
    <div
      className="ip-slot"
      data-testid={`slot-${slot.name}`}
      data-editable={slot.editable ? undefined : "false"}
      onMouseEnter={() => onHighlight?.(firstSrc)}
      onMouseLeave={() => onHighlight?.(null)}
    >
      <div className="ip-slot-head">
        <code className="ip-slot-name" title={title || undefined}>
          {slot.name}
        </code>
        <span className="ip-slot-summary">{slotSummary(slot)}</span>
        <span className="ip-slot-actions">
          <button
            type="button"
            className="ip-slot-btn"
            data-testid={`slot-fill-${slot.name}`}
            disabled={disabled}
            title={slot.editable ? (n === 0 ? "Fill with a component" : "Add a component") : "Fill with a component (the agent writes it: this slot is code)"}
            aria-label={n === 0 || slot.written === "code" ? `Fill ${slot.name}` : `Add to ${slot.name}`}
            onClick={() => onPick({ slot: slot.name, mode: n === 0 || slot.written === "code" ? "fill" : "insert" })}
          >
            +
          </button>
          <Menu trigger={<button type="button" className="ip-slot-btn" aria-label={`${slot.name} actions`} disabled={disabled}>⋯</button>} items={slotMenu} aria-label={`${slot.name} actions`} align="end" />
        </span>
      </div>
      {n > 0 && slot.written !== "code" && (
        <ol className="ip-slot-items">
          {slot.items.map((item, i) => {
            const label = slotItemLabel(item);
            const menu: MenuEntry[] = [
              ...(item.src && onSelect ? [{ label: "Select", onSelect: () => onSelect(item.src!) }] : []),
              { label: "Replace…", onSelect: () => onPick({ slot: slot.name, mode: "replace", index: i }), disabled },
              ...(item.kind === "text" ? [{ label: "Edit text", onSelect: () => onText({ slot: slot.name, index: i, draft: item.text ?? "" }), disabled }] : []),
              { separator: true },
              { label: "Remove", onSelect: () => onOp({ op: "clear", slot: slot.name, index: i }), disabled: disabled || (n === 1 && slot.required), danger: true },
            ];
            return (
              <li key={i} className="ip-slot-item" data-testid={`slot-${slot.name}-item`} onMouseEnter={() => onHighlight?.(item.src ?? firstSrc)}>
                <button
                  type="button"
                  className="ip-slot-item-label"
                  data-kind={item.kind}
                  title={item.kind === "element" ? (item.src ? `Select ${label} (${item.src})` : label) : item.kind === "text" ? "Edit text" : "Code: use the prompt"}
                  disabled={item.kind === "expression" || (item.kind === "element" && (!item.src || !onSelect)) || (item.kind === "text" && disabled)}
                  onClick={() => (item.kind === "text" ? onText({ slot: slot.name, index: i, draft: item.text ?? "" }) : item.src && onSelect?.(item.src))}
                >
                  {label}
                </button>
                {n > 1 && (
                  <>
                    <button type="button" className="ip-slot-btn" aria-label={`Move ${label} up`} disabled={disabled || i === 0} onClick={() => onOp({ op: "move", slot: slot.name, index: i, to: i - 1 })}>
                      ↑
                    </button>
                    <button type="button" className="ip-slot-btn" aria-label={`Move ${label} down`} disabled={disabled || i === n - 1} onClick={() => onOp({ op: "move", slot: slot.name, index: i, to: i + 1 })}>
                      ↓
                    </button>
                  </>
                )}
                <Menu trigger={<button type="button" className="ip-slot-btn" aria-label={`${label} actions`}>⋯</button>} items={menu} aria-label={`${label} actions`} align="end" />
              </li>
            );
          })}
        </ol>
      )}
      {texting && <SlotText texting={texting} disabled={disabled} onChange={onText} onCommit={onCommitText} />}
      {picking && <SlotPicker slot={slot} picking={picking} catalog={catalog} own={own} disabled={disabled} onChoose={(c) => onChoose(picking, c)} onClose={() => onPick(null)} />}
    </div>
  );
}

function SlotText({ texting, disabled, onChange, onCommit }: { texting: Texting; disabled: boolean; onChange: (t: Texting | null) => void; onCommit: (t: Texting) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="ip-slot-text">
      <input
        ref={ref}
        className="ip-insp-input"
        type="text"
        aria-label={`Text for ${texting.slot}`}
        value={texting.draft}
        disabled={disabled}
        onChange={(e) => onChange({ ...texting, draft: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") onCommit(texting);
          if (e.key === "Escape") onChange(null);
        }}
      />
      <button type="button" className="ip-slot-btn" disabled={disabled} onClick={() => onCommit(texting)}>
        Set
      </button>
    </div>
  );
}

function SlotPicker({
  slot,
  picking,
  catalog,
  own,
  disabled,
  onChoose,
  onClose,
}: {
  slot: SlotInfo;
  picking: Picking;
  catalog: CatalogComponent[] | null;
  own: string;
  disabled: boolean;
  onChoose: (c: CatalogComponent) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const { fits, others } = useMemo(() => slotFits(slot, filterComponents([...(catalog ?? [])], query), own), [slot, catalog, query, own]);
  const verb = picking.mode === "replace" ? `Replace ${slotItemLabel(slot.items[picking.index ?? 0] ?? { kind: "text" })} with` : picking.mode === "insert" ? `Add to ${slot.name}` : `Fill ${slot.name} with`;
  const list = (title: string, items: CatalogComponent[]) =>
    items.length > 0 && (
      <li>
        <h4 className="ip-swap-h">{title}</h4>
        <ul className="ip-swap-list">
          {items.map((c) => (
            <li key={`${c.file}#${c.name}`}>
              <button type="button" className="ip-swap-item" data-testid="slot-choice" disabled={disabled} title={`${c.file}:${c.line}`} onClick={() => onChoose(c)}>
                <code>{`<${c.name}>`}</code>
                <span className="ip-swap-file">{c.file}</span>
              </button>
            </li>
          ))}
        </ul>
      </li>
    );
  return (
    <div className="ip-slot-picker" role="group" aria-label={verb} data-testid="slot-picker">
      <div className="ip-slot-picker-head">
        <span>{verb}</span>
        <button type="button" className="ip-slot-btn" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <input
        ref={ref}
        type="search"
        className="ip-comps-search"
        placeholder="Search the library"
        aria-label="Search the library"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      />
      {catalog === null ? (
        <p className="ip-muted">Loading components…</p>
      ) : fits.length + others.length === 0 ? (
        <p className="ip-muted">No components{query ? ` match “${query}”` : ""}.</p>
      ) : (
        <ul className="ip-audit-list ip-swap-groups">
          {list(others.length ? "Fits" : "Components", fits)}
          {list("Other components", others)}
        </ul>
      )}
    </div>
  );
}
