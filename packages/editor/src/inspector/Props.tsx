/**
 * IN-5 Props (#547, master doc › E09 Inspector): a component instance's props, from the component's TypeScript types.
 * An enum is a menu, a boolean a toggle, a string text, a number a stepper (↑ ↓, ⇧ by 10), a slot reads "2 children",
 * and a value computed in code is read-only and says "set in code". "+ variant" is disabled until the composer
 * (slice 4). Each edit is optimistic: the row shows the new value at once, the host writes the call site's attribute,
 * then the rows are read again; a failed write springs back with a note. No Simple depth (Decisions 29 Nov).
 *
 * Shown for one component instance only (IN-15: several things show no props).
 */
import { useEffect, useState, type KeyboardEvent } from "react";
import { useOverlay, type ElementRef } from "../overlay/selection.js";
import { useCommands, type EditorCommands } from "../stores.js";
import type { InstanceProps, PropInput, PropRow } from "./propsCommands.js";
import { VariantForm } from "./VariantForm.js";
import { applied, readOnly, shownValue, stepNumber, toggleShown } from "./propsModel.js";

const NOTE = "Couldn't save that. It's back as it was.";

type Load = { kind: "loading" } | { kind: "ok"; data: InstanceProps } | { kind: "error" };

export function PropsSection({ el, route }: { el: ElementRef; route?: string }) {
  const commands = useCommands();
  return <PropsPanel el={el} {...(route ? { route } : {})} getProps={commands.getProps} setProp={commands.setProp} />;
}

export interface PropsPanelProps {
  el: Pick<ElementRef, "name" | "src" | "usage">;
  route?: string;
  getProps: EditorCommands["getProps"];
  setProp: EditorCommands["setProp"];
}

/** The section itself, on the host's two commands (PropsSection reads them from the editor's). */
export function PropsPanel({ el, route, getProps, setProp }: PropsPanelProps) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [version, setVersion] = useState(0);
  const rev = useOverlay((s) => s.rev);
  // Optimistic rows by name, until the next read.
  const [pending, setPending] = useState<Record<string, PropRow>>({});
  const [note, setNote] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // A reload of the page gives the same call site a new mark (`file:line:col#rev`). It is the same instance: its rows stay
  // while they are read again, or a pick made meanwhile would be lost with the menu it was made in.
  const place = `${el.name}|${el.src.split("#")[0]}|${el.usage?.split("#")[0] ?? ""}`;

  useEffect(() => {
    if (!getProps) return;
    let live = true;
    getProps({ component: el.name, ...(el.usage ? { usage: el.usage } : {}) }).then(
      (data) => {
        if (!live) return;
        setLoad({ kind: "ok", data });
        setPending({});
      },
      () => live && setLoad({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [getProps, el.name, el.usage, version, rev]);

  // Another instance: drop the last one's rows at once, so nothing is written at its call site meanwhile.
  useEffect(() => {
    setNote(null);
    setPending({});
    setLoad({ kind: "loading" });
  }, [place]);

  if (!getProps) return null;
  if (load.kind !== "ok") {
    return (
      <div className="v-sec" data-testid="editor-props">
        <span className="v-sh">Props</span>
        <p className="v-note">{load.kind === "loading" ? "Reading the props…" : "Couldn't read the props."}</p>
      </div>
    );
  }
  const { site, props } = load.data;
  if (!props.length) return null;
  const variantProps = props.filter((p) => p.kind === "select" && (p.values?.length ?? 0) > 0 && !p.extra);

  const set = async (row: PropRow, input: PropInput) => {
    if (!site || !setProp) return;
    setNote(null);
    setPending((p) => ({ ...p, [row.name]: applied(row, input) }));
    // The rows may be from before a reload; the instance's own mark is the newest.
    const at = el.usage && el.usage.split("#")[0] === site.split("#")[0] ? el.usage : site;
    const ok = await Promise.resolve(setProp({ site: at, row, input, ...(route ? { route } : {}) })).then(
      (r) => r !== false,
      () => false,
    );
    if (!ok) {
      setPending((p) => {
        const { [row.name]: _gone, ...rest } = p;
        return rest;
      });
      setNote(NOTE);
      return;
    }
    setVersion((v) => v + 1);
  };

  return (
    <div className="v-sec" data-testid="editor-props" data-site={site ?? undefined}>
      <span className="v-sh">
        Props
        {variantProps.length > 0 && (
          <button type="button" className="n" aria-expanded={adding} data-testid="editor-props-variant" onClick={() => setAdding((a) => !a)}>
            + variant
          </button>
        )}
      </span>
      {props.map((p) => (
        <PropField key={p.name} row={pending[p.name] ?? p} ro={readOnly(p, site) || !setProp} onSet={(input) => void set(p, input)} />
      ))}
      {adding && variantProps.length > 0 && (
        <VariantForm component={el.name} rows={variantProps} {...(route ? { route } : {})} onDone={() => setAdding(false)} />
      )}
      {note && (
        <p className="v-note" role="status" data-testid="editor-props-note">
          {note}
        </p>
      )}
    </div>
  );
}

function PropField({ row, ro, onSet }: { row: PropRow; ro: boolean; onSet: (input: PropInput) => void }) {
  const title = row.description ?? (row.type || undefined);
  const common = { "data-testid": "editor-prop", "data-prop": row.name, "data-kind": row.kind, title };
  if (ro) {
    const shown = shownValue(row);
    return (
      <div className="v-f v-f--ro" role="textbox" aria-readonly="true" aria-label={`${row.name}${shown ? ` ${shown}` : ""}, set in code`} {...common}>
        <span className="k">{row.name}</span>
        {shown && <span className="val">{shown}</span>}
        <span className="u">set in code</span>
      </div>
    );
  }
  if (row.kind === "toggle") {
    const on = toggleShown(row);
    return (
      <div className="v-f v-f--toggle" {...common}>
        <span className="k">{row.name}</span>
        <button type="button" role="switch" className="v-tg" aria-checked={on} aria-label={row.name} onClick={() => onSet({ kind: "toggle", on: !on })} />
      </div>
    );
  }
  if (row.kind === "select") {
    return (
      <label className="v-f" {...common}>
        <span className="k">{row.name}</span>
        <select aria-label={row.name} value={row.current?.value ?? ""} onChange={(e) => onSet({ kind: "select", choice: e.target.value })}>
          <option value="">{row.default ? `${row.default} (default)` : "Default"}</option>
          {(row.values ?? []).map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return <TextProp row={row} common={common} onSet={onSet} />;
}

/** A string or a number: ↵ (or leaving it) commits, Esc reverts; a number steps on ↑ ↓, ⇧ by 10. */
function TextProp({ row, common, onSet }: { row: PropRow; common: Record<string, string | undefined>; onSet: (input: PropInput) => void }) {
  const was = row.current?.value ?? "";
  const [text, setText] = useState(was);
  useEffect(() => setText(was), [was]);
  const number = row.kind === "number";
  const commit = (t: string) => {
    if (t === was) return;
    onSet(number ? { kind: "number", text: t } : { kind: "text", text: t });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit(text);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setText(was);
    } else if (number && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      setText(stepNumber(text === "" ? (row.default ?? "") : text, e.key === "ArrowUp" ? 1 : -1, e.shiftKey));
    }
  };
  return (
    <label className="v-f" {...common}>
      <span className="k">{row.name}</span>
      <input
        aria-label={row.name}
        value={text}
        placeholder={row.default ?? ""}
        inputMode={number ? "decimal" : undefined}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => commit(text)}
      />
      {number && <span className="u">↑↓</span>}
    </label>
  );
}
