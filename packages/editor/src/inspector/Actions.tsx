/**
 * The Design tab's tail (#547, master doc › E09 Inspector): IN-9 Accessibility (the text's contrast, and Add label for
 * a control or image the page can't name), then the element's actions: Reset element to the session's start, Create
 * component from it, and Detach for an instance. Each is a direct edit the daemon writes as one History step (no agent),
 * through the host's commands; a refusal shows the daemon's words under the buttons and nothing changes.
 */
import { useEffect, useState, type FormEvent } from "react";
import type { Frame } from "../doc.js";
import { useOverlay, type ElementRef } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import type { AttrInfo } from "./commands.js";
import { contrastOf, type A11yLite } from "./contrast.js";

/** `alt` on an image, `aria-label` on everything else. */
export const labelAttr = (tag: string): "alt" | "aria-label" => (tag.toLowerCase() === "img" ? "alt" : "aria-label");

export function AccessibilitySection({ el, frame, a11y, onDone }: { el: ElementRef; frame: Frame | null; a11y: A11yLite | null; onDone: () => void }) {
  const c = useCommands();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<AttrInfo | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const contrast = a11y ? contrastOf(a11y) : null;
  const missing = !!a11y?.missingLabel;
  // The attribute goes to the call site for an instance (the component has to pass it on), else the element's own line.
  const target = el.usage ?? el.src;
  const attr = labelAttr(el.isComponent ? "" : el.name);
  useEffect(() => {
    setOpen(false);
    setInfo(null);
    setNote(null);
  }, [target]);
  if (!contrast && !missing) return null;
  const show = async () => {
    setOpen(true);
    if (info || !c.attrInfo) return;
    try {
      const i = await c.attrInfo(target, attr);
      setInfo(i);
      setText(i.current ?? i.suggestion ?? "");
    } catch (e) {
      setInfo({ editable: false, reason: e instanceof Error ? e.message : String(e) });
    }
  };
  const apply = async (e: FormEvent) => {
    e.preventDefault();
    if (!c.setAttr || !text.trim() || busy) return;
    setBusy(true);
    try {
      await c.setAttr({ target, name: attr, value: text.trim(), expect: info?.current ?? null, ...(frame?.route ? { route: frame.route } : {}) });
      setOpen(false);
      setNote(null);
      onDone();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="v-sec" data-testid="editor-design-a11y">
      <span className="v-sh">Accessibility</span>
      {contrast && (
        <div className={`v-f v-f--ro${contrast.pass ? "" : " v-f--warn"}`} data-testid="editor-a11y-contrast" data-pass={contrast.pass}>
          <span className="k">Contrast</span>
          <span className="val">
            {contrast.approximate ? "about " : ""}
            {contrast.ratio}:1
          </span>
          <span className="u">{contrast.pass ? "passes AA" : `needs ${contrast.need}:1`}</span>
        </div>
      )}
      {missing && !open && (
        <div className="v-f v-f--warn v-f--ro" data-testid="editor-a11y-missing">
          <span className="k">Name</span>
          <span className="val">Missing label</span>
          {c.setAttr && (
            <button type="button" className="u ed-insp-link" data-testid="editor-a11y-add" onClick={() => void show()}>
              Add label
            </button>
          )}
        </div>
      )}
      {missing && open && (
        <form className="ed-insp-form" onSubmit={(e) => void apply(e)} data-testid="editor-a11y-form">
          {info && !info.editable ? (
            <p className="ed-insp-note" role="status">
              {info.reason ?? "The code computes it, so it can't be written here."}
            </p>
          ) : (
            <>
              <label className="v-f">
                <span className="k">{attr}</span>
                <input
                  autoFocus
                  aria-label={`The ${attr} to write`}
                  placeholder={info?.suggestion ?? "What it does, in words"}
                  value={text}
                  disabled={busy}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
              <div className="v-acts ed-insp-actions">
                <button type="submit" className="ip-kit-btn ip-kit-btn--sm" disabled={busy || !text.trim()} data-testid="editor-a11y-apply">
                  Add label
                </button>
                <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={() => setOpen(false)}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </form>
      )}
      {note && (
        <p className="ed-insp-note" role="status" data-testid="editor-a11y-note">
          {note}
        </p>
      )}
    </div>
  );
}

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;

export function ElementActions({ el, frame, onDone }: { el: ElementRef; frame: Frame | null; onDone: () => void }) {
  const c = useCommands();
  const [changed, setChanged] = useState<{ ok: boolean; why?: string } | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const route = frame?.route ? { route: frame.route } : {};
  const rev = useOverlay((s) => s.rev);
  useEffect(() => {
    setNaming(false);
    setNote(null);
    setChanged(null);
  }, [c, el.src]);
  useEffect(() => {
    if (!c.revertInfo) return;
    let live = true;
    c.revertInfo(el.src).then(
      (i) => live && setChanged({ ok: i.changed, ...(i.error ? { why: i.error } : {}) }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [c, el.src, rev]);
  const run = async (what: () => Promise<{ message: string }>) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await what();
      setNote(r.message);
      setNaming(false);
      onDone();
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const site = el.usage ?? el.src;
  const canCreate = !!c.createComponent;
  const canDetach = !!c.detachInstance && el.isComponent && !!el.usage;
  const canRevert = !!c.revertElement;
  if (!canCreate && !canDetach && !canRevert) return null;
  const invalid = !PASCAL.test(name);
  return (
    <div className="v-sec ed-insp-actions" data-testid="editor-design-actions">
      {canRevert && (
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm"
          aria-disabled={changed?.ok ? undefined : true}
          title={changed?.ok ? "Put this element back as it was when the session began" : (changed?.why ?? "Nothing changed on this element this session")}
          disabled={busy}
          data-testid="editor-action-revert"
          onClick={() => changed?.ok && void run(() => c.revertElement!(el.src, frame?.route))}
        >
          Reset element
        </button>
      )}
      {canCreate && (
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={busy} data-testid="editor-action-create" onClick={() => setNaming((n) => !n)}>
          Create component
        </button>
      )}
      {canDetach && (
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm"
          disabled={busy}
          title="Put this component's markup here, as plain elements"
          data-testid="editor-action-detach"
          onClick={() => void run(() => c.detachInstance!({ src: site, ...route }))}
        >
          Detach
        </button>
      )}
      {naming && (
        <form
          className="ed-insp-form"
          data-testid="editor-create-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) void run(() => c.createComponent!({ src: site, name, ...route }));
          }}
        >
          <label className="v-f">
            <span className="k">Name</span>
            <input
              autoFocus
              aria-label="Component name"
              placeholder="StatusPill"
              spellCheck={false}
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button type="submit" className="ip-kit-btn ip-kit-btn--sm" disabled={busy || invalid} data-testid="editor-create-apply">
            Create
          </button>
        </form>
      )}
      {note && (
        <p className="ed-insp-note" role="status" data-testid="editor-action-note">
          {note}
        </p>
      )}
    </div>
  );
}
