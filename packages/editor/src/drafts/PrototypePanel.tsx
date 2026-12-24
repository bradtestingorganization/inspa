/** A prototype open in Pages: play it, add it to the app, and its steps in order. */
import { useState } from "react";
import type { PrototypeDoc } from "@inspa/protocol";
import { compose } from "../composer/compose.js";
import { useDeletes } from "../deletes/deletes.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { useCommands, useDoc, useViewApi } from "../stores.js";
import { RowMenu } from "../surfaces/RowMenu.js";
import { toast } from "../surfaces/toasts.js";
import { useLookAt } from "./lookAt.js";
import { appPages, StepTag } from "./PrototypeCard.js";
import { linkHint, prototypes, usePrototypes, type Prototype } from "./prototypes.js";
import "./prototypes.css";

/** A step for an app page, with a name of its own in this prototype's steps. */
export function withPage(doc: PrototypeDoc, page: { name: string; route: string }): PrototypeDoc {
  const base =
    page.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "page";
  let id = base;
  for (let n = 2; doc.steps.some((s) => s.id === id); n++) id = `${base}-${n}`;
  return { ...doc, steps: [...doc.steps, { id, name: page.name, route: page.route.split("?")[0]! }] };
}

/** In Pages, under the app's pages: the prototypes, each opening its steps, and a new one. */
export function PrototypeRows() {
  const list = usePrototypes((s) => s.list);
  const view = useViewApi();
  const canAsk = can(useRole(), "prompt");
  if (!list.length && !canAsk) return null;
  return (
    <div className="pt-list" data-testid="prototype-list">
      {list.length > 0 && <h3>Prototypes</h3>}
      {list.map((p) => (
        <div key={p.slug} className="pt-item">
          <button type="button" data-testid="prototype-row" onClick={() => prototypes.setState({ open: p.slug })}>
            <span>{p.doc.title}</span>
            <StepTag ours />
          </button>
          <PrototypeMenu proto={p} quiet />
        </div>
      ))}
      {canAsk && (
        <button type="button" className="pt-new" data-testid="prototype-new" onClick={() => view.getState().openSheet("new-prototype")}>
          <Plus />
          New prototype
        </button>
      )}
    </div>
  );
}

export const Plus = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);

export function PrototypeMenu({ proto, quiet = false }: { proto: Prototype; quiet?: boolean }) {
  const deletes = useDeletes();
  if (!deletes) return null;
  return (
    <RowMenu
      label={`More for ${proto.doc.title}`}
      testId="prototype-more"
      {...(quiet ? { className: "ed-more--quiet" } : {})}
      items={[{ id: "delete", label: "Delete prototype", danger: true, run: () => void deletes.prototype(proto) }]}
    />
  );
}

export function PrototypePanel({ proto: { slug, doc } }: { proto: Prototype }) {
  const look = useLookAt();
  const { prototypes: cmd } = useCommands();
  const pages = appPages(useDoc((s) => s.frames));
  const [adding, setAdding] = useState(false);
  return (
    <div className="pt-panel" data-testid="prototype-panel">
      <header className="v-ph ed-chat-ph">
        <button type="button" className="ed-chat-back" data-testid="prototype-panel-back" onClick={() => prototypes.setState({ open: null })}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9.5 3.5L5 8l4.500 4.500" />
          </svg>
          Pages
        </button>
        <h2 className="ed-ph-t">
          <b>{doc.title}</b>
        </h2>
        <PrototypeMenu proto={{ slug, doc }} />
      </header>
      <div className="pt-panel-a">
        <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => prototypes.setState({ playing: slug })}>
          Play
        </button>
        <button type="button" className="ip-kit-btn" onClick={() => prototypes.setState({ adding: slug })}>
          Add to app
        </button>
      </div>
      <ol className="pt-panel-steps">
        {doc.steps.map((s, i) => {
          const on = doc.links.find((l) => l.from === s.id);
          const note = s.note ?? (on ? linkHint(on) : s.over ? "Opens over the page" : undefined);
          return (
            <li key={s.id}>
              <button type="button" data-testid="prototype-panel-step" onClick={() => look({ slug, doc }, s.id)}>
                <span className="pt-n">{i + 1}</span>
                <span className="t">
                  <b>{s.name}</b>
                  {note && <span>{note}</span>}
                </span>
                <StepTag ours={!!s.screen} />
              </button>
            </li>
          );
        })}
      </ol>
      <button type="button" className="pt-add" aria-expanded={adding} data-testid="prototype-add-step" onClick={() => setAdding(!adding)}>
        <Plus />
        Add a step
      </button>
      {adding && (
        <div className="pt-list pt-add-list" data-testid="prototype-add-list">
          <button
            type="button"
            onClick={() => {
              setAdding(false);
              compose({ text: "Add a step where ", where: "prototype" });
            }}
          >
            <span>A new screen, made by Claude</span>
            <StepTag ours />
          </button>
          {pages.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setAdding(false);
                cmd?.save(slug, withPage(doc, f)).catch((e: unknown) => toast(e instanceof Error && e.message ? e.message : "The step wasn't added"));
              }}
            >
              <span>{f.name}</span>
              <StepTag ours={false} />
            </button>
          ))}
        </div>
      )}
      <p className="pt-foot">Prototype screens run inside your app, with its real parts and data. They stay out of your pull request until you add them.</p>
    </div>
  );
}
