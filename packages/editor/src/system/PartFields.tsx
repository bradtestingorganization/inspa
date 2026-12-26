/** What can be set on a component before it is on a page: its kinds, its words, and what is on or off. */
import type { LibraryPart } from "./commands.js";
import type { ChosenLook } from "./libraryView.js";
import { kindTitle, kindWord, words } from "./model.js";

export function Seg<T extends string>({
  label,
  options,
  value,
  onPick,
}: {
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T | undefined;
  onPick: (id: T) => void;
}) {
  return (
    <div className="v-seg ed-lib-seg" role="group" aria-label={label} data-many={options.length > 3 ? "" : undefined}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onPick(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The words and numbers of one of the project's own components that are worth a field: what it says, not how it is wired. */
const fieldsOf = (part: LibraryPart) =>
  part.props.filter(
    (p) => /^\s*(string|number)\s*$/.test(p.type) && !p.values?.length && !/^(children|className|id|key|name|style|href|src|to|htmlFor|type)$/.test(p.name),
  );

export function PartFields({ part, chosen, choose }: { part: LibraryPart; chosen: ChosenLook; choose: (next: Partial<ChosenLook>) => void }) {
  const said = chosen.words ?? part.words;
  const fields = fieldsOf(part);
  const set = (prop: string, value: string | number | boolean) => choose({ props: { ...chosen.props, [prop]: value } });
  return (
    <>
      {part.kinds.map((k) => (
        <div key={k.prop} className="ed-la-sec">
          <h4>{kindTitle(k.prop)}</h4>
          <Seg
            label={kindTitle(k.prop)}
            options={k.values.map((v) => ({ id: v, label: kindWord(v) }))}
            value={String(chosen.props[k.prop] ?? k.default ?? "")}
            onPick={(v) => set(k.prop, v)}
          />
        </div>
      ))}
      {(said !== null || !!fields.length) && (
        <div className="ed-la-sec">
          <h4>Words</h4>
          {said !== null && (
            <label className="ed-la-field">
              <span>Label</span>
              <input value={said} onChange={(e) => choose({ words: e.target.value })} />
            </label>
          )}
          {fields.map((f) => {
            const number = /number/.test(f.type);
            return (
              <label key={f.name} className="ed-la-field">
                <span>{words(f.name)}</span>
                <input
                  type={number ? "number" : "text"}
                  value={String(chosen.props[f.name] ?? f.default ?? "")}
                  onChange={(e) => set(f.name, number ? e.target.valueAsNumber || 0 : e.target.value)}
                />
              </label>
            );
          })}
        </div>
      )}
      {!!part.flags.length && (
        <div className="ed-la-sec">
          <h4>On or off</h4>
          {part.flags.map((f) => {
            const on = (chosen.props[f] ?? part.props.find((p) => p.name === f)?.default === "true") === true;
            return (
              <div key={f} className="ed-la-flag">
                <span>{words(f)}</span>
                <button type="button" role="switch" className="v-tg" aria-checked={on} aria-label={words(f)} onClick={() => set(f, !on)} />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
