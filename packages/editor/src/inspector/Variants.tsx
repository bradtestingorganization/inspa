/**
 * Variants, at the top of Design: the props that pick the picked component's look (`variant`, `size`, a switch), each
 * written where the component is used. A link drawn as a button (`<Button asChild>`) has the button's too. A pick shows
 * at once; one that can't be saved springs back and says why.
 */
import { useEffect, useRef, useState } from "react";
import { type ElementRef, useOverlay } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import { OWN } from "./motionModel.js";
import { Pick } from "./Pick.js";
import type { VariantGroupLite, VariantRow, WrittenProp } from "./propsCommands.js";
import { VariantForm } from "./VariantForm.js";
import { variantName, variantPick, variantShown } from "./variantModel.js";

const plain = (src: string) => src.split("#")[0]!;

export function VariantsSection({ el, route, everywhere = false }: { el: ElementRef; route?: string; everywhere?: boolean }) {
  const { getVariants, setVariant } = useCommands();
  const rev = useOverlay((s) => s.rev);
  // While the page loads again after an edit, the same instance is found before where it is used: it is still used there.
  const used = useRef<{ of: string; usage: string } | null>(null);
  const of = `${el.frameId} ${plain(el.src)} ${el.nth} ${el.name}`;
  if (el.usage) used.current = { of, usage: el.usage };
  const src = el.usage ?? (el.isComponent && used.current?.of === of ? plain(used.current.usage) : el.src);
  const place = plain(src);
  /** The page doesn't say where this one is used; its code may, when that is in one place only. */
  const lost = el.isComponent && src === el.src ? el.name : undefined;
  const [read, setRead] = useState<{ place: string; groups: VariantGroupLite[] } | null>(null);
  /** What was picked and isn't read back from the code yet, by place and prop; undefined: taken away. */
  const [picked, setPicked] = useState<ReadonlyMap<string, WrittenProp | undefined>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const edits = useRef({ made: 0, saving: 0 });

  useEffect(() => {
    if (!getVariants) return;
    let live = true;
    const { made } = edits.current;
    (lost ? getVariants(src, lost) : getVariants(src)).then(
      (groups) => {
        if (!live) return;
        setRead({ place, groups });
        if (made === edits.current.made && !edits.current.saving) setPicked(new Map());
      },
      // The page is behind the code for a moment after an edit: what was read stays until it is read again.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [getVariants, src, lost, place, version, rev]);

  useEffect(() => {
    setNote(null);
    setPicked(new Map());
    setAdding(null);
  }, [place]);

  if (!getVariants || read?.place !== place || !read.groups.length) return null;

  const pick = async (group: VariantGroupLite, row: VariantRow, choice: string) => {
    if (!setVariant || choice === variantShown(row)) return;
    const { value, next } = variantPick(row, choice, group.spreads);
    if (value.kind === "remove" && !row.current) return;
    const key = `${group.src} ${row.name}`;
    setNote(null);
    setPicked((p) => new Map(p).set(key, next));
    edits.current.made++;
    edits.current.saving++;
    try {
      await setVariant({
        component: group.component,
        src: group.src,
        name: row.name,
        value,
        ...(plain(group.src) === place || lost ? {} : { within: src }),
        expect: row.current?.value ?? null,
        ...(route ? { route } : {}),
      });
    } catch (e) {
      setPicked((p) => new Map([...p].filter(([k]) => k !== key)));
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      edits.current.saving--;
      setVersion((v) => v + 1);
    }
  };

  return (
    <>
      {read.groups.map((group) => {
        const rows = group.props.map((p): VariantRow => {
          const key = `${group.src} ${p.name}`;
          if (!picked.has(key)) return p;
          const { current: _was, ...rest } = p;
          const now = picked.get(key);
          return now ? { ...rest, current: now } : rest;
        });
        const lists = group.definition ? rows.filter((r) => r.kind === "choice") : [];
        return (
          <div key={group.src} className="v-sec" data-testid="editor-variants" data-component={group.component} data-site={group.src}>
            <span className="v-sh">
              {/* The panel's header names what is picked; a second component says which one it is. */}
              {plain(group.src) === place || group.component === lost ? "Variants" : `${group.component} variants`}
              {lists.length > 0 && (
                <button
                  type="button"
                  className="n"
                  aria-expanded={adding === group.src}
                  data-testid="editor-variants-add"
                  onClick={() => setAdding(adding === group.src ? null : group.src)}
                >
                  + variant
                </button>
              )}
            </span>
            {rows.map((row) => (
              <VariantField key={row.name} row={row} disabled={!setVariant} onPick={(choice) => void pick(group, row, choice)} />
            ))}
            {everywhere && <p className="v-note">Changes only this one, not every use.</p>}
            {adding === group.src && <VariantForm component={group.definition!} rows={lists} {...(route ? { route } : {})} onDone={() => setAdding(null)} />}
          </div>
        );
      })}
      {note && (
        <p className="ed-insp-note" role="status" data-testid="editor-variants-note">
          {note}
        </p>
      )}
    </>
  );
}

function VariantField({ row, disabled, onPick }: { row: VariantRow; disabled: boolean; onPick: (choice: string) => void }) {
  const name = variantName(row.name);
  const shown = variantShown(row);
  if (row.current?.kind === "expression") {
    return (
      <div className="v-f v-f--ro" role="textbox" aria-readonly="true" aria-label={`${name}, set in code`} title={row.current.value} data-variant={row.name}>
        <span className="k">{name}</span>
        <span className="val">{row.current.value}</span>
        <span className="u">set in code</span>
      </div>
    );
  }
  if (row.kind === "switch") {
    const on = shown === "true";
    return (
      <div className="v-f v-f--toggle" title={row.description} data-variant={row.name}>
        <span className="k">{name}</span>
        <button
          type="button"
          role="switch"
          className="v-tg"
          aria-checked={on}
          aria-label={name}
          disabled={disabled}
          data-testid={`editor-variant-${row.name}`}
          onClick={() => onPick(String(!on))}
        />
      </div>
    );
  }
  const known = shown !== null && row.values.includes(shown);
  // With no default in the code, going back is leaving it out again.
  const back = row.default === undefined && row.current ? [{ id: "", label: "Default" }] : [];
  return (
    <Pick
      label={name}
      value={known ? shown : OWN}
      choices={[...back, ...row.values.map((v) => ({ id: v, label: v }))]}
      other={shown ?? "Default"}
      testId={`editor-variant-${row.name}`}
      disabled={disabled}
      onPick={onPick}
    />
  );
}
