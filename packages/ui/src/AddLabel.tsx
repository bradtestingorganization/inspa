/**
 * Add label (#505): under the Accessibility section's "Missing label", a one-line form that writes
 * `alt` (on an `<img>`) or `aria-label` (everything else) into the element's JSX as one
 * deterministic edit, no agent. It suggests text where it's obvious (an icon child's name,
 * `TrashIcon` → "Delete"; an image's file name), says which file will change before Apply (this
 * instance or the component, as the Inspector does), and refuses to overwrite an attribute the
 * code computes (`aria-label={t("delete")}`).
 */
import { useEffect, useRef, useState } from "react";
import { ApiError, type AttrInfoResponse, type SetAttrRequest, type SetAttrResponse } from "./api.js";
import { shortLocation, usesLabel, type EditScope } from "./protocol.js";

/** `alt` on an image, `aria-label` on everything else. */
export function labelAttr(tag: string): "alt" | "aria-label" {
  return tag.toLowerCase() === "img" ? "alt" : "aria-label";
}

export interface AddLabelTarget {
  /** The host element's `data-inspa-src`. */
  src: string;
  /** Lower-case DOM tag. */
  tag: string;
  /** `data-inspa-component`. */
  component: string;
  /** Call site of a shared component (`data-inspa-usage`), when it's rendered inside one. */
  usage?: string;
}

/** Where the label goes for the Inspector's instance/component choice, and how to say it. */
export function labelTarget(t: AddLabelTarget, scope: EditScope, uses?: number): { target: string; where: string } {
  const dep = /(^|\/)node_modules\//.test(t.src);
  if (t.usage && (scope === "instance" || dep)) {
    return { target: t.usage, where: `This instance (${shortLocation(t.usage)}): <${t.component}> must pass it to its element` };
  }
  if (t.usage) {
    const n = usesLabel(uses);
    return { target: t.src, where: `The <${t.component}> component (${shortLocation(t.src)})${n ? `, ${n}` : ""}` };
  }
  return { target: t.src, where: t.src.replace(/:\d+$/, "") };
}

export interface AddLabelProps {
  element: AddLabelTarget;
  scope: EditScope;
  uses?: number;
  attrInfo: (target: string, name: "alt" | "aria-label") => Promise<AttrInfoResponse>;
  setAttr: (req: SetAttrRequest) => Promise<SetAttrResponse>;
  route?: () => { route?: string };
  busy?: boolean;
  onApplied: (res: SetAttrResponse) => void;
}

type Load = { kind: "loading" } | { kind: "ok"; info: AttrInfoResponse } | { kind: "error"; message: string };

export function AddLabel({ element, scope, uses, attrInfo, setAttr, route, busy = false, onApplied }: AddLabelProps) {
  const name = labelAttr(element.tag);
  const { target, where } = labelTarget(element, scope, uses);
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [text, setText] = useState("");
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoad({ kind: "loading" });
    setError(null);
    attrInfo(target, name).then(
      (info) => {
        if (!live) return;
        setLoad({ kind: "ok", info });
        setText((t) => t || (info.current?.kind === "string" ? info.current.value : "") || info.suggestion || "");
        setTimeout(() => inputRef.current?.select(), 0);
      },
      (e: unknown) => live && setLoad({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [open, target, name, attrInfo]);

  if (!open) {
    return (
      <div className="ip-a11y-row ip-addlabel-row">
        <span className="ip-insp-label" />
        <button type="button" className="ip-insp-suggest" data-testid="add-label-open" onClick={() => setOpen(true)} disabled={busy}>
          Add label
        </button>
      </div>
    );
  }

  const info = load.kind === "ok" ? load.info : null;
  const blocked = info && !info.editable ? (info.reason ?? `${name} can't be changed here.`) : null;
  const canApply = !!info && !blocked && !!text.trim() && !applying && !busy;

  const apply = async () => {
    if (!canApply || !info) return;
    setApplying(true);
    setError(null);
    try {
      const res = await setAttr({
        target,
        name,
        value: text,
        expect: info.current?.kind === "string" ? info.current.value : null,
        ...(route?.() ?? {}),
      });
      setOpen(false);
      setText("");
      onApplied(res);
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(false);
    }
  };

  return (
    <form
      className="ip-addlabel"
      data-testid="add-label"
      aria-label="Add label"
      onSubmit={(e) => {
        e.preventDefault();
        void apply();
      }}
    >
      <label className="ip-addlabel-field">
        <code>{name}</code>
        <input
          ref={inputRef}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={name === "alt" ? "Describe the image" : "What it does, e.g. Delete"}
          aria-label={name === "alt" ? "Alt text" : "Accessible label"}
          data-testid="add-label-input"
          disabled={!!blocked || applying}
        />
      </label>
      <div className="ip-addlabel-where ip-muted" data-testid="add-label-where">
        Changes {where}
      </div>
      {load.kind === "loading" && <div className="ip-muted">Reading the code…</div>}
      {load.kind === "error" && (
        <div className="ip-a11y-fail" role="alert" data-testid="add-label-error">
          {load.message}
        </div>
      )}
      {blocked && (
        <div className="ip-muted" data-testid="add-label-blocked">
          {blocked}
        </div>
      )}
      {error && (
        <div className="ip-a11y-fail" role="alert" data-testid="add-label-error">
          {error}
        </div>
      )}
      <div className="ip-addlabel-actions">
        <button type="submit" className="ip-submit" data-testid="add-label-apply" disabled={!canApply}>
          {applying ? "Applying…" : "Apply"}
        </button>
        <button type="button" className="ip-cancel" onClick={() => setOpen(false)} disabled={applying}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// demo for #674 (throwaway draft PR, never merged)
