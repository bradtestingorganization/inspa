/**
 * The strip of tabs at the top of Inspa's window, with Home first and always there, and under it what the tab in front
 * shows. A tab that is not in front stays as it is, out of sight: its canvas, its chat and what an agent does in it.
 */
import { useEffect, useRef, type Dispatch, type KeyboardEvent, type ReactNode } from "react";
import { getAppearance, setAppearance } from "../kit/appearance.js";
import { nativeFolderPicker } from "../shell/launcherLink.js";
import { DESKTOP_TAB, tabKeyOf, type FromTab, type TabTarget, type ToTab } from "../shell/tabLink.js";
import { folderName } from "./context.js";
import { ORIGINAL } from "./projects.js";
import { tabTitle, type Tab, type Tabs, type TabsAction } from "./openTabs.js";

/** The longest a tab that is being closed is waited for while it writes its last change. */
const CLOSE_MS = 2500;

interface TauriGlobal {
  core?: { invoke?: (cmd: string, args: object) => Promise<unknown> };
}
interface DesktopWindow extends Window {
  __TAURI__?: TauriGlobal;
  __INSPA_UPDATE_READY__?: unknown;
  /** The desktop app calls this when a notification is clicked, once its window is in front (apps/desktop, notify.rs). */
  __inspaNotificationClick?: (tag: string) => void;
}

const Cross = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />
  </svg>
);

const Mark = () => (
  <svg className="tb-mark" viewBox="14.5 14.5 75 75" fill="none" aria-hidden="true">
    <path d="M78 30H86V86H30V78" stroke="currentColor" strokeWidth="5" strokeLinecap="square" />
    <rect x="22" y="22" width="56" height="56" stroke="var(--sel)" strokeWidth="5" />
    {[17.3, 73.3].flatMap((x) =>
      [17.3, 73.3].map((y) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="9.4" height="9.4" rx="1.2" fill="var(--on-ink)" stroke="var(--sel)" strokeWidth="3.6" />
      )),
    )}
    <path d="M34.5 53.3A15.5 15.5 0 0 1 65.5 53.3A8.9 8.9 0 0 1 47.7 53.3" stroke="currentColor" strokeWidth="6.2" strokeLinecap="round" />
  </svg>
);

export function TabsWindow({
  state,
  dispatch,
  onGo,
  end,
  children,
}: {
  state: Tabs;
  dispatch: Dispatch<TabsAction>;
  /** A tab asks for something else to be opened. */
  onGo: (from: Tab, to: TabTarget, tell: (tab: string, message: ToTab) => void) => void;
  /** At the end of the strip, while Home is in front. */
  end: ReactNode;
  /** Home. */
  children: ReactNode;
}) {
  const { tabs, active } = state;
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const strip = useRef<HTMLDivElement>(null);
  const leaving = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const now = useRef({ state, onGo });
  now.current = { state, onGo };

  const tell = (id: string, message: ToTab) => {
    const frame = frames.current.get(id);
    if (frame) frame.contentWindow?.postMessage(message, new URL(frame.src).origin);
  };
  const gone = (id: string) => {
    clearTimeout(leaving.current.get(id));
    leaving.current.delete(id);
    dispatch({ do: "close", ids: [id] });
  };
  const close = (id: string) => {
    if (leaving.current.has(id)) return;
    leaving.current.set(
      id,
      setTimeout(() => gone(id), CLOSE_MS),
    );
    tell(id, { type: "inspa:window-close" });
  };
  const press = (key: "next" | "previous" | "close") => {
    if (key !== "close") return dispatch({ do: "step", by: key === "next" ? 1 : -1 });
    if (now.current.state.active) close(now.current.state.active);
  };
  const acts = useRef({ gone, press, tell });
  acts.current = { gone, press, tell };

  useEffect(() => {
    const win = window as DesktopWindow;
    /** Which tab a notification came from, to go back to it. */
    const notified = new Map<string, string>();
    const hear = (e: MessageEvent) => {
      const id = [...frames.current].find(([, f]) => f.contentWindow === e.source)?.[0];
      const frame = id && frames.current.get(id);
      const from = now.current.state.tabs.find((t) => t.id === id);
      if (!id || !frame || !from || e.origin !== new URL(frame.src).origin) return;
      const m = e.data as FromTab;
      if (m?.type === "inspa:tab-about") {
        dispatch({ do: "about", id, about: m.about });
        // A browser asks once, when there is something to tell later. The desktop app has its own way.
        if (m.about.working && !win.__TAURI__ && typeof Notification !== "undefined" && Notification.permission === "default")
          void Notification.requestPermission();
        if (win.__INSPA_UPDATE_READY__ === true) acts.current.tell(id, { type: "inspa:window-update", ready: true });
      } else if (m?.type === "inspa:tab-go") now.current.onGo(from, m.target, acts.current.tell);
      else if (m?.type === "inspa:tab-key") acts.current.press(m.key);
      else if (m?.type === "inspa:tab-ready-to-close") {
        if (leaving.current.has(id)) acts.current.gone(id);
      } else if (m?.type === "inspa:tab-theme") {
        if (m.theme !== getAppearance()) setAppearance(m.theme);
      } else if (m?.type === "inspa:tab-pick-folder") {
        const answer = (folder?: string | null) => acts.current.tell(id, { type: "inspa:window-folder", folder });
        const pick = nativeFolderPicker(win, m.title);
        if (pick) void pick().then(answer, () => answer());
        else answer();
      } else if (m?.type === "inspa:tab-notify") {
        const { title, body, tag } = m;
        notified.set(tag, id);
        const clicked = () => {
          dispatch({ do: "show", id });
          acts.current.tell(id, { type: "inspa:window-notified", tag });
        };
        const invoke = win.__TAURI__?.core?.invoke;
        if (invoke) void invoke("notify", { title, body, tag }).catch(() => undefined);
        else if (typeof Notification !== "undefined" && Notification.permission === "granted")
          new Notification(title, { body, tag }).onclick = () => {
            window.focus();
            clicked();
          };
      }
    };
    win.__inspaNotificationClick = (tag) => {
      const id = notified.get(tag);
      if (!id) return;
      dispatch({ do: "show", id });
      acts.current.tell(id, { type: "inspa:window-notified", tag });
    };
    const update = () => {
      for (const id of frames.current.keys()) acts.current.tell(id, { type: "inspa:window-update", ready: win.__INSPA_UPDATE_READY__ === true });
    };
    const key = (e: globalThis.KeyboardEvent) => {
      const k = tabKeyOf(e);
      if (!k || document.querySelector("dialog[open]") || (k === "close" && !now.current.state.active)) return;
      e.preventDefault();
      acts.current.press(k);
    };
    // Picked on Home or in a tab, a theme is every tab's.
    const themed = new MutationObserver(() => {
      for (const id of frames.current.keys()) acts.current.tell(id, { type: "inspa:window-theme", theme: getAppearance() });
    });
    themed.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    window.addEventListener("message", hear);
    window.addEventListener("inspa:update-ready", update);
    window.addEventListener("keydown", key);
    return () => {
      delete win.__inspaNotificationClick;
      themed.disconnect();
      window.removeEventListener("message", hear);
      window.removeEventListener("inspa:update-ready", update);
      window.removeEventListener("keydown", key);
    };
  }, [dispatch]);

  // The keyboard is in what is in front, and its label is in view.
  useEffect(() => {
    if (active) frames.current.get(active)?.contentWindow?.focus();
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const t = tabs.find((x) => x.id === active);
    document.title = t ? `${tabTitle(t)} · Inspa` : "Inspa";
    // Only when another one comes in front.
  }, [active]);

  const arrows = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    all[(at + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length]?.focus();
  };

  return (
    <div className="tb-window">
      <header className="tb-bar" data-testid="tabs">
        <div className="tb-list" role="tablist" aria-label="Home and open designs" onKeyDown={arrows}>
          <button
            type="button"
            role="tab"
            id="tab-home"
            className="tb-tab tb-home"
            aria-selected={active === null}
            data-testid="tab-home"
            onClick={() => dispatch({ do: "show", id: null })}
          >
            <Mark />
            Home
          </button>
          <div ref={strip} className="tb-strip" role="presentation">
            {tabs.map((t) => {
              const title = tabTitle(t);
              const said = t.working ? ", an agent is working" : t.news ? ", an agent finished" : "";
              return (
                <div
                  key={t.id}
                  className="tb-item"
                  data-active={t.id === active ? "" : undefined}
                  // The wheel's button closes it, as in a browser.
                  onAuxClick={(e) => e.button === 1 && close(t.id)}
                >
                  <button
                    type="button"
                    role="tab"
                    id={`tab-${t.id}`}
                    className="tb-tab"
                    aria-selected={t.id === active}
                    aria-controls={`panel-${t.id}`}
                    aria-label={`${title}, ${t.project}${said}`}
                    title={`${t.name ?? title}\n${t.root}`}
                    data-testid="tab"
                    onClick={() => dispatch({ do: "show", id: t.id })}
                  >
                    {t.working || t.news ? <i className="tb-dot" data-working={t.working ? "" : undefined} /> : null}
                    <span className="tb-name">{title}</span>
                    {title === t.project ? (
                      t.slug === ORIGINAL && t.name ? (
                        <span className="tb-of">{t.name}</span>
                      ) : null
                    ) : (
                      <span className="tb-of">{t.project}</span>
                    )}
                  </button>
                  <button type="button" className="tb-close" aria-label={`Close ${title}`} data-testid="tab-close" onClick={() => close(t.id)}>
                    <Cross />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        {active === null ? <div className="tb-end">{end}</div> : null}
      </header>
      <div className="tb-page" role="tabpanel" aria-labelledby="tab-home" hidden={active !== null}>
        {children}
      </div>
      {tabs.map((t) => (
        <iframe
          key={`${t.id}:${t.loads}`}
          ref={(el) => {
            if (el) frames.current.set(t.id, el);
            else frames.current.delete(t.id);
          }}
          id={`panel-${t.id}`}
          role="tabpanel"
          aria-labelledby={`tab-${t.id}`}
          className="tb-frame"
          name={"__TAURI__" in window ? DESKTOP_TAB : undefined}
          src={t.url}
          title={`${tabTitle(t)}, ${folderName(t.root)}`}
          data-testid="tab-frame"
          data-active={t.id === active ? "" : undefined}
          // Out of sight it keeps its size, so its canvas stays where it was.
          inert={t.id !== active}
          allow="clipboard-read; clipboard-write; fullscreen"
          onLoad={(e) => t.id === active && e.currentTarget.contentWindow?.focus()}
        />
      ))}
    </div>
  );
}
