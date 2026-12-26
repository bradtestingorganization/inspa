/**
 * Compare: one page in two designs (or the original app), side by side or one over the other, and what is different on
 * it. Both apps run while it is open.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ORIGINAL_APP, type DesignComparison } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { PAGE_H, PAGE_W } from "../flow/routes.js";
import { panelLink } from "../panels/panelLink.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { Slider } from "../surfaces/compare.js";
import { toast } from "../surfaces/toasts.js";
import { useAppLook } from "../frames/facts.js";
import { bare, originalName, pagesOf, plural, whatOf, why } from "./model.js";
import { Seg } from "./Seg.js";
import "./designs.css";

export function Compare({ onClose }: { onClose: () => void }) {
  const list = useSession((s) => s.designs);
  const { designs: cmd } = useCommands();
  const frames = useDoc((s) => s.frames);
  const shown = pagesOf(frames);
  const selected = useView((s) => s.focusedFrame ?? s.selected);
  const view = useViewApi();
  const [[a, b], setPair] = useState<[string, string]>(() => {
    const open = list?.open ?? ORIGINAL_APP;
    return [ORIGINAL_APP, open === ORIGINAL_APP ? (list?.designs[0]?.slug ?? ORIGINAL_APP) : open];
  });
  const [picked, setPicked] = useState<string | null>(selected);
  const [mode, setMode] = useState<"side" | "top">("side");
  const [found, setFound] = useState<DesignComparison | string | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  // The list comes first: an app that starts keeps the machine busy.
  const urlA = useUrl(a, found !== null);
  const urlB = useUrl(b, found !== null);

  const asked = useRef(0);
  const look = useCallback(async () => {
    const mine = ++asked.current;
    const r = await cmd?.compare(a, b).catch((e: unknown) => why(e, "The two couldn't be compared"));
    if (r && mine === asked.current) setFound(r);
  }, [cmd, a, b]);
  useEffect(() => {
    setFound(null);
    void look();
    return () => void asked.current++;
  }, [look]);
  const copy = async (key: string, from: string, to: string, steps: number[], over: number[] = []) => {
    setCopying(key);
    try {
      await cmd!.copy({ from, to, steps, over });
      await look();
      toast(`Copied to ${nameOf(to)}`);
    } catch (e) {
      toast(why(e, "It wasn't copied"));
    } finally {
      setCopying(null);
    }
  };

  // The panel steps back to its rail, and opening a part of it leaves Compare.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const panels = panelLink(view);
    if (!panels) return;
    const was = panels.getState().open;
    panels.getState().setOpen(null);
    view.getState().setCanvas("frames");
    const offPanels = panels.subscribe((s) => s.open && close.current());
    const offCanvas = view.subscribe((s) => s.canvas !== "frames" && close.current());
    return () => {
      offPanels();
      offCanvas();
      if (!panels.getState().open) panels.getState().setOpen(was);
    };
  }, [view]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);

  const changed = typeof found === "object" ? (found?.pages ?? []) : [];
  // A page only the other one has (the first page of a new project, say) is not on this canvas.
  const others = changed.flatMap(({ page: route }) =>
    route && !shown.some((p) => bare(p.route) === route)
      ? [
          {
            id: route,
            route,
            name: route === "/" ? "Home" : (frames.find((f) => bare(f.route) === route)?.name ?? route),
            x: 0,
            y: 0,
            w: PAGE_W,
            h: PAGE_H,
            src: null,
          },
        ]
      : [],
  );
  const pages: readonly Frame[] = [...shown, ...others];
  const differs = (p: Frame) => changed.some((c) => c.page === bare(p.route));
  const page = pages.find((p) => p.id === picked) ?? pages.find(differs) ?? pages[0];
  const nameOf = (slug: string) => (slug === ORIGINAL_APP ? originalName(list) : (list?.designs.find((d) => d.slug === slug)?.name ?? slug));
  // Changes made on no page can show anywhere.
  const rows = changed.filter((c) => c.page === null || (page && c.page === bare(page.route))).flatMap((c) => c.differences);
  const side = (slug: string, url: string | Error | null, onPick: (slug: string) => void) => (
    <Side slug={slug} onPick={onPick} onClose={onClose}>
      {mode === "side" && page ? <App page={page} url={url} name={nameOf(slug)} /> : null}
    </Side>
  );
  if (!list) return null;
  if (!page)
    return (
      <section className="ds-cmp" aria-label="Compare" data-testid="compare">
        <div className="ds-bar" role="toolbar" aria-label="Compare">
          <button type="button" className="ip-kit-btn" onClick={onClose} data-testid="compare-done">
            Done
          </button>
        </div>
        <p className="ds-quiet" role="status">
          {found === null ? "Looking for differences…" : "There are no pages to compare yet."}
        </p>
      </section>
    );
  return (
    <section className="ds-cmp" aria-label="Compare" data-testid="compare">
      <div className="ds-bar" role="toolbar" aria-label="Compare">
        <label className="ds-pick">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
            <rect x="2" y="2.5" width="8.5" height="7" rx="1.2" />
            <path d="M5.5 9.5v2.8c0 .7.5 1.2 1.2 1.2h6.1c.7 0 1.2-.5 1.2-1.2V7.7c0-.7-.5-1.2-1.2-1.2h-2.3" />
          </svg>
          <select ref={first} aria-label="Page" value={page.id} onChange={(e) => setPicked(e.target.value)} data-testid="compare-page">
            {(
              [
                ["Different", pages.filter(differs)],
                ["The same", pages.filter((p) => !differs(p))],
              ] as const
            ).map(([label, some]) =>
              some.length ? (
                <optgroup key={label} label={label}>
                  {some.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              ) : null,
            )}
          </select>
        </label>
        <span className="ed-div" aria-hidden="true" />
        <Seg
          label="How to compare"
          value={mode}
          onPick={setMode}
          options={[
            ["side", "Side by side"],
            ["top", "On top"],
          ]}
        />
        <span className="ed-div" aria-hidden="true" />
        <button type="button" className="ip-kit-btn" onClick={onClose} data-testid="compare-done">
          Done
        </button>
      </div>
      <div className="ds-sides" data-mode={mode}>
        {side(a, urlA, (slug) => setPair([slug, b]))}
        {side(b, urlB, (slug) => setPair([a, slug]))}
        {mode === "top" ? <App page={page} url={urlA} other={urlB} name={nameOf(a)} otherName={nameOf(b)} /> : null}
      </div>
      <div className="ds-diff" data-testid="compare-list">
        <table>
          <thead>
            <tr>
              <th scope="col">What's different</th>
              <th scope="col">{nameOf(a)}</th>
              <th scope="col">{nameOf(b)}</th>
              <th scope="col">
                <span className="ds-hid">Copy</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const ways = [
                { from: a, to: b, side: r.a, over: r.b },
                { from: b, to: a, side: r.b, over: r.a },
              ].filter((w) => w.side && w.to !== ORIGINAL_APP);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: two rows can say the same, and the list is replaced whole
                <tr key={i}>
                  <th scope="row">{whatOf(r)}</th>
                  <td data-same={r.a ? undefined : ""}>{r.a?.text ?? "As it was"}</td>
                  <td data-same={r.b ? undefined : ""}>{r.b?.text ?? "As it was"}</td>
                  <td className="ds-copy">
                    {ways.map((w) => (
                      <button
                        key={w.to}
                        type="button"
                        className="ip-kit-btn ip-kit-btn--sm"
                        disabled={copying !== null}
                        onClick={() => void copy(`${i} ${w.to}`, w.from, w.to, w.side!.steps, w.over?.steps)}
                      >
                        {copying === `${i} ${w.to}` ? "Copying…" : `Copy to ${nameOf(w.to)}`}
                      </button>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length ? null : (
          <p className="ds-quiet" role="status">
            {typeof found === "string"
              ? found
              : found === null
                ? "Looking for differences…"
                : a === b
                  ? "Pick two different designs."
                  : `${page.name} is the same in both.`}
          </p>
        )}
      </div>
    </section>
  );
}

/** Where a design's app answers, once it runs; an Error when it didn't start. */
function useUrl(slug: string, ready: boolean): string | Error | null {
  const { designs: cmd } = useCommands();
  const [url, setUrl] = useState<{ slug: string; at: string | Error } | null>(null);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    cmd?.start(slug).then(
      (at) => live && setUrl({ slug, at }),
      (e: unknown) => live && setUrl({ slug, at: new Error(why(e, "Its app didn't start")) }),
    );
    return () => {
      live = false;
    };
  }, [cmd, slug, ready]);
  return url?.slug === slug ? url.at : null;
}

function Side({ slug, onPick, onClose, children }: { slug: string; onPick: (slug: string) => void; onClose: () => void; children: React.ReactNode }) {
  const list = useSession((s) => s.designs)!;
  const { designs: cmd } = useCommands();
  const [opening, setOpening] = useState(false);
  const d = list.designs.find((x) => x.slug === slug);
  const open = () => {
    if (slug === list.open) return onClose();
    setOpening(true);
    // The canvas loads again on it, or it opens in a tab of its own and this window closes.
    cmd?.open(slug).then(onClose, (e: unknown) => {
      setOpening(false);
      toast(why(e, "That design didn't open"));
    });
  };
  return (
    <div className="ds-side" data-testid="compare-side">
      <div className="ds-side-h">
        <select className="ds-which" aria-label="Design" value={slug} onChange={(e) => onPick(e.target.value)}>
          <option value={ORIGINAL_APP}>{originalName(list)}</option>
          {list.designs.map((x) => (
            <option key={x.slug} value={x.slug}>
              {x.name}
            </option>
          ))}
        </select>
        <span className="ds-quiet">{d ? plural(d.changes, "change") : list.original.baseRef ? `As it is on ${list.original.baseRef}` : ""}</span>
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={opening} onClick={open}>
          {opening ? "Opening…" : "Open"}
        </button>
      </div>
      {children}
    </div>
  );
}

/** The page in one app, or in two with a line to drag between them. */
function App({
  page,
  url,
  name,
  other,
  otherName,
}: {
  page: Frame;
  url: string | Error | null;
  name: string;
  other?: string | Error | null;
  otherName?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const look = useAppLook(page.id);
  const k = size.w / page.w;
  const h = k ? size.h / k : 0;
  const at = (u: string) => new URL(page.route, u).toString();
  const bad = [url, other].find((u) => u instanceof Error);
  const ready = typeof url === "string" && (otherName === undefined || typeof other === "string");
  return (
    <div ref={box} className="ds-app">
      {bad ? (
        <p role="alert">{bad.message}</p>
      ) : !ready || !h ? (
        <p role="status">Starting the app…</p>
      ) : (
        <div style={{ width: page.w, height: h, transform: `scale(${k})`, ["--ed-px" as string]: `${1 / k}px`, ["--ed-chrome" as string]: 1 / k }}>
          {typeof other === "string" ? (
            <Slider page={page.id} w={page.w} h={h} src={at(url as string)} afterSrc={at(other)} before={name} after={otherName!} />
          ) : (
            <iframe
              name={look.name}
              style={{ colorScheme: look.colorScheme }}
              src={at(url as string)}
              title={`${page.name} in ${name}`}
              width={page.w}
              height={h}
            />
          )}
        </div>
      )}
    </div>
  );
}
