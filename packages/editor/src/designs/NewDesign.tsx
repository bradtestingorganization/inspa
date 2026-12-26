/** New design: its name, what it starts from, and which pages are in it. */
import { useState, type FormEvent } from "react";
import { ORIGINAL_APP } from "@inspa/protocol";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useDoc, useSession, useView } from "../stores.js";
import { capital, pagesOf, plural, why } from "./model.js";
import { Seg } from "./Seg.js";
import "./designs.css";

type Which = "picked" | "all" | "some";

export function NewDesign({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const project = useSession((s) => s.project);
  const list = useSession((s) => s.designs);
  const { designs: cmd } = useCommands();
  const pages = pagesOf(useDoc((s) => s.frames));
  const selection = useView((s) => s.selection);
  // What was picked when it opened: the canvas behind it can't be picked on meanwhile.
  const picked = pages.filter((p) => selection.includes(p.id));
  const current = list?.designs.find((d) => d.slug === list.open);
  const [name, setName] = useState("");
  const [from, setFrom] = useState(ORIGINAL_APP);
  const [which, setWhich] = useState<Which>(picked.length ? "picked" : "all");
  const [some, setSome] = useState<readonly string[]>(picked.map((p) => p.id));
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  const hint = (picked[0] ?? pages[1] ?? pages[0])?.name;
  const chosen = which === "all" ? null : which === "picked" ? picked : pages.filter((p) => some.includes(p.id));
  const ready = !!name.trim() && chosen?.length !== 0 && !state.busy;
  const pickedName = picked.length === 1 ? picked[0]!.name : plural(picked.length, "page");
  const note =
    which === "all"
      ? "Every page is in it."
      : which === "picked"
        ? `You had ${pickedName} picked. The other pages stay closed, and you can add them later.`
        : "The other pages stay closed, and you can add them later.";

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || !cmd) return;
    setState({ busy: true, error: null });
    try {
      // The canvas loads again on the new design, or it opens in a tab of its own.
      await cmd.create({ name: name.trim(), ...(from === ORIGINAL_APP ? {} : { from }), ...(chosen ? { pages: chosen.map((p) => p.route) } : {}) });
      onClose();
    } catch (err) {
      setState({ busy: false, error: why(err, "The design wasn't made") });
    }
  };
  const base = list?.original.baseRef;
  return (
    <Sheet
      size="md"
      title={project ? `New design in ${project}` : "New design"}
      subtitle="Try something without touching your other designs."
      onClose={onClose}
      closing={closing}
      testId="new-design"
      footer={
        <>
          <span className="ds-note" role={state.error ? "alert" : undefined} data-error={state.error ? "" : undefined}>
            {state.error ?? "Saved on its own branch. Your work in progress stays where it is."}
          </span>
          <button type="button" className="ip-kit-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="ds-new" className="ip-kit-btn ip-kit-btn--primary" disabled={!ready}>
            {state.busy ? "Creating…" : "Create design"}
          </button>
        </>
      }
    >
      <form id="ds-new" className="ds-form" onSubmit={(e) => void create(e)}>
        <label className="ds-lab">
          Name
          <input
            className="ds-in"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            placeholder={hint ? `Calmer ${hint} page` : "Calmer header"}
            data-testid="new-design-name"
          />
        </label>
        <fieldset className="ds-lab">
          <legend>Start from</legend>
          <div className="ds-cards">
            <Card
              value={ORIGINAL_APP}
              from={from}
              onPick={setFrom}
              title={list?.original.direct ? "The project" : "The original app"}
              text={list?.original.direct ? "With everything made so far" : base ? `${capital(base)}, with nothing changed` : "With nothing changed"}
            />
            {current ? (
              <Card
                value={current.slug}
                from={from}
                onPick={setFrom}
                title={`A copy of ${current.name}`}
                text={current.changes ? `Keeps its ${plural(current.changes, "change")}` : "It has no changes yet"}
              />
            ) : null}
          </div>
        </fieldset>
        <div className="ds-lab">
          Pages in it
          <Seg
            label="Pages in it"
            value={which}
            onPick={setWhich}
            options={[
              ...(picked.length ? ([["picked", `Only ${pickedName}`]] as const) : []),
              ["all", `All ${plural(pages.length, "page")}`],
              ["some", "Pick some"],
            ]}
          />
          {which === "some" ? (
            <div className="ds-pages">
              {pages.map((p) => (
                <label key={p.id}>
                  <input
                    type="checkbox"
                    checked={some.includes(p.id)}
                    onChange={(e) => setSome((s) => (e.target.checked ? [...s, p.id] : s.filter((x) => x !== p.id)))}
                  />
                  {p.name}
                  <span className="ed-mono">{p.route}</span>
                </label>
              ))}
            </div>
          ) : null}
          <span className="ds-note">{note}</span>
        </div>
      </form>
    </Sheet>
  );
}

function Card({ value, from, onPick, title, text }: { value: string; from: string; onPick: (v: string) => void; title: string; text: string }) {
  return (
    <label className="ds-card">
      <input type="radio" name="from" value={value} checked={from === value} onChange={() => onPick(value)} />
      <span>
        <b>{title}</b>
        <span>{text}</span>
      </span>
    </label>
  );
}
