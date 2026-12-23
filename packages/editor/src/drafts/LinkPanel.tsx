/** The right panel's Link part: what takes you from an element of a prototype's step to another step, and how it looks. */
import type { PrototypeDoc, PrototypeLink } from "@inspa/protocol";
import { useContext, useEffect, type ReactNode } from "react";
import { Seg } from "../inspector/Seg.js";
import type { InspectorStore } from "../inspector/store.js";
import { iframeOf } from "../layers/frameTree.js";
import { OverlayContext, useOverlay, type ElementRef } from "../overlay/selection.js";
import { useCommands, useDoc } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { useLookAt } from "./lookAt.js";
import { usePageBoxes } from "./pageBoxes.js";
import { KEY_WORD, linkBoxes, linkWord, plainSrc, prototypes, rowOf, sameLine, stepFrameId, stepOfFrame, usePrototypes, type Prototype } from "./prototypes.js";
import "./prototypes.css";

/** The link the panel is about: the one from the element picked on a step, else the one picked on the canvas. */
export function linkAt(list: readonly Prototype[], picked: { slug: string; at: number } | null, el: ElementRef | undefined) {
  const on = stepOfFrame(list, el?.frameId);
  if (on && el) {
    const at = on.proto.doc.links.findIndex((l) => l.from === on.step.id && sameLine(l.src, el.src) && (l.nth === undefined || l.nth === el.nth));
    return { proto: on.proto, step: on.step, at, el };
  }
  const proto = picked && list.find((p) => p.slug === picked.slug);
  const link = proto ? proto.doc.links[picked!.at] : undefined;
  const step = link && proto!.doc.steps.find((s) => s.id === link.from);
  return proto && link && step ? { proto, step, at: picked!.at, el: undefined } : null;
}

/** Whether the Link part has something to show. A link picked on the canvas opens it, and leaves with what it was about. */
export function useLinkTab(store: InspectorStore): boolean {
  const el = useOverlay((s) => s.selection[0]);
  const overlay = useContext(OverlayContext);
  const picked = usePrototypes((s) => s.link);
  const has = usePrototypes((s) => linkAt(s.list, s.link, el) !== null);
  useEffect(() => {
    if (!picked) return;
    overlay?.getState().select(null);
    store.getState().setTab("link");
    store.getState().setHidden(false);
  }, [picked, overlay, store]);
  useEffect(() => {
    if (el && prototypes.getState().link) prototypes.setState({ link: null });
  }, [el]);
  useEffect(() => {
    if (!has && store.getState().tab === "link") store.getState().setTab("design");
  }, [has, store]);
  return has;
}

export function LinkPanel() {
  const el = useOverlay((s) => s.selection[0]);
  const list = usePrototypes((s) => s.list);
  const picked = usePrototypes((s) => s.link);
  const frames = useDoc((d) => d.frames);
  const { prototypes: cmd } = useCommands();
  const about = linkAt(list, picked, el);
  const frameId = about ? stepFrameId(about.proto.slug, about.step.id) : "";
  const page = usePageBoxes(frames.find((f) => f.id === frameId)?.src ?? null, () => iframeOf(frameId)?.contentWindow, frameId, 2000);
  const look = useLookAt();
  const linked = about && !about.el ? `${about.proto.slug} ${about.at}` : null;
  // Picked on the canvas: its step moves clear of this panel, after the panel's own shift.
  useEffect(() => {
    if (!linked) return;
    const id = requestAnimationFrame(() => look(about!.proto, about!.step.id));
    return () => cancelAnimationFrame(id);
  }, [linked]);
  if (!about) return null;
  const { proto, step, at } = about;
  const { doc, slug } = proto;
  const link = at >= 0 ? doc.links[at]! : null;
  const src = link?.src ?? (about.el ? plainSrc(about.el.src) : undefined);
  const here = linkBoxes({ src }, page.boxes);
  const words = textOf(page.tree, src, link?.nth ?? about.el?.nth);
  const same = link ? linkBoxes({ src, text: link.text ?? words }, page.boxes, page.tree).length : 0;
  const row = link ? rowOf((about.el && here[about.el.nth]) ?? linkBoxes(link, page.boxes, page.tree)[0], page.tree) : {};
  const to = link && doc.steps.find((s) => s.id === link.to);

  const save = (next: PrototypeDoc) => {
    const saved = cmd?.save(slug, next).catch((e: unknown) => toast(e instanceof Error && e.message ? e.message : "The link wasn't saved"));
    // The app's pages may load again after a save, and lose the picked element: from here the panel is about the link.
    const on = at >= 0 ? at : next.links.length - 1;
    if (next.links.length >= doc.links.length && next.links[on]) prototypes.setState({ link: { slug, at: on } });
    return saved;
  };
  const change = (patch: Partial<PrototypeLink>) => link && void save({ ...doc, links: doc.links.map((l, i) => (i === at ? { ...l, ...patch } : l)) });
  const goTo = (id: string) => {
    if (link && !id) return void save({ ...doc, links: doc.links.filter((_, i) => i !== at) });
    if (link) return change({ to: id });
    if (!id || !about.el) return;
    const fresh: PrototypeLink = {
      from: step.id,
      to: id,
      src,
      ...(words ? { text: words } : {}),
      nth: about.el.nth,
      when: "click",
      motion: "none",
      ms: 220,
      feel: "soft",
    };
    void save({ ...doc, links: [...doc.links, fresh] });
  };
  return (
    <div className="pt-link-panel" data-testid="link-panel">
      <section>
        <h3>
          <span className="pt-dia" aria-hidden="true" />
          {link?.text ?? words ?? about.el?.name ?? (src ? "This part" : "The step before")}
        </h3>
        {src && (
          <code title={src}>
            {src
              .split("/")
              .pop()!
              .replace(/^(.*?:\d+):\d+$/, "$1")}
          </code>
        )}
        {!src && <p>Nothing starts this link yet, so Play goes on with the arrow. Take Edit, pick a part of {step.name}, and choose where it goes.</p>}
        {link && here.length > 1 && (
          <Seg
            label="Which ones"
            testId="link-which"
            options={[
              { id: "one", label: "This one" },
              { id: "every", label: same > 1 && (link.text ?? words) ? `Every ${link.text ?? words}` : "Every one" },
            ]}
            value={link.nth === undefined ? "every" : "one"}
            onChange={(v) =>
              change(
                v === "one"
                  ? { nth: Math.max(0, here.indexOf(linkBoxes(link, page.boxes, page.tree)[0]!)) }
                  : { nth: undefined, ...(same > 1 ? {} : { text: undefined }) },
              )
            }
          />
        )}
      </section>
      {link && (
        <Part title="When">
          <Seg
            label="When"
            testId="link-when"
            options={[
              { id: "click", label: "Clicked" },
              { id: "hover", label: "Hovered" },
              { id: "key", label: "Key" },
            ]}
            value={link.when}
            onChange={(when) => change({ when, ...(when === "key" ? { key: link.key ?? "Enter" } : {}) })}
          />
          {link.when === "key" && (
            <label className="pt-field">
              Key
              <input
                readOnly
                value={linkWord(link)}
                aria-label="Press the key"
                data-testid="link-key"
                onKeyDown={(e) => {
                  if (e.key === "Tab" || (e.key.length > 1 && !(e.key in KEY_WORD))) return;
                  e.preventDefault();
                  e.stopPropagation();
                  change({ key: e.key });
                }}
              />
            </label>
          )}
        </Part>
      )}
      <Part title="Go to">
        <div className="pt-select">
          <select aria-label="Go to" value={link?.to ?? ""} data-testid="link-to" onChange={(e) => goTo(e.target.value)}>
            <option value="">Nowhere</option>
            {doc.steps
              .filter((s) => s.id !== step.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
          {to?.screen && <span className="pt-tag">Prototype</span>}
        </div>
      </Part>
      {link && to?.screen && (to.over || step.route || step.over) && (
        <Part title="Open it">
          <Seg
            label="Open it"
            testId="link-over"
            options={[
              { id: "over", label: "Over the page" },
              { id: "page", label: "As a page" },
            ]}
            value={to.over ? "over" : "page"}
            onChange={(v) =>
              void save({
                ...doc,
                steps: doc.steps.map((s) => {
                  if (s.id !== to.id) return s;
                  const { over: _over, ...rest } = s;
                  return v === "over" ? { ...rest, over: step.route ?? step.over } : rest;
                }),
              })
            }
          />
        </Part>
      )}
      {link && (
        <Part title="Motion">
          <Seg
            label="Motion"
            testId="link-motion"
            options={[
              { id: "none", label: "None" },
              { id: "fade", label: "Fade" },
              { id: "rise", label: "Rise" },
              { id: "slide", label: "Slide" },
            ]}
            value={link.motion}
            onChange={(motion) => change({ motion })}
          />
          {link.motion !== "none" && (
            <div className="pt-two">
              <label className="pt-field">
                Time
                <input
                  key={link.ms}
                  type="number"
                  min={0}
                  max={2000}
                  step={20}
                  defaultValue={link.ms}
                  data-testid="link-ms"
                  onBlur={(e) => {
                    const ms = Math.round(Math.min(2000, Math.max(0, Number(e.target.value) || 0)));
                    if (ms !== link.ms) change({ ms });
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
                <span>ms</span>
              </label>
              <label className="pt-field">
                Feel
                <select value={link.feel} onChange={(e) => change({ feel: e.target.value as PrototypeLink["feel"] })}>
                  <option value="soft">Soft</option>
                  <option value="quick">Quick</option>
                  <option value="even">Even</option>
                </select>
              </label>
            </div>
          )}
        </Part>
      )}
      {to?.screen && Object.keys(row).length > 0 && (
        <Part title="Bring along">
          {Object.entries(row).map(([name, value]) => (
            <div key={name} className="pt-field" data-testid="link-bring">
              {name}
              <b>{value}</b>
            </div>
          ))}
        </Part>
      )}
      <p className="pt-foot">Links belong to the prototype. Your app doesn't change until you add it.</p>
    </div>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h4>{title}</h4>
    {children}
  </section>
);

/** The words of the `nth` element written at `src`. */
function textOf(tree: Parameters<typeof linkBoxes>[2] = [], src: string | undefined, nth = 0): string | undefined {
  const rows: string[] = [];
  const walk = (nodes: NonNullable<typeof tree>) => {
    for (const n of nodes) {
      if (n.hidden) continue;
      if (sameLine(n.src, src) || sameLine(n.usage, src)) rows.push(n.text?.trim() ?? "");
      walk(n.children);
    }
  };
  walk(tree);
  return rows[nth]?.slice(0, 120) || undefined;
}
