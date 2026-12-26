/** This editor as a tab of Inspa's window: it says what it shows, and hears when it is closed. */
import { LIBRARY } from "@inspa/protocol";
import { isLive, originalName, showInLibrary, type RunsStore, type SessionStore } from "@inspa/editor";
import { useEffect } from "react";
import { getAppearance, setAppearance } from "../kit/appearance.js";
import { IN_LIBRARY, tabKeyOf, type TabAbout, type TabLink } from "../shell/tabLink.js";
import { saved } from "./hostInspector.js";
import { UPDATE_READY_EVENT } from "./hostUpdate.js";

export function aboutOf(store: SessionStore, runs: Pick<RunsStore, "getState">, library = IN_LIBRARY): TabAbout {
  const { project, designs, agent } = store.getState();
  return {
    project,
    slug: library ? LIBRARY : (designs?.open ?? null),
    name: library ? "Library" : designs ? (designs.designs.find((d) => d.slug === designs.open)?.name ?? originalName(designs)) : null,
    working: agent === "working" || runs.getState().runs.some(isLive),
  };
}

export function useTab(link: TabLink | null, store: SessionStore, runs: Pick<RunsStore, "getState" | "subscribe">): void {
  useEffect(() => {
    if (!link) return;
    let said = "";
    const say = () => {
      const about = aboutOf(store, runs);
      const now = JSON.stringify(about);
      if (now === said) return;
      said = now;
      link.send({ type: "inspa:tab-about", about });
    };
    say();
    const offs = [
      store.subscribe(say),
      runs.subscribe(say),
      link.on((m) => {
        if (m.type === "inspa:window-close") void saved().finally(() => link.send({ type: "inspa:tab-ready-to-close" }));
        if (m.type === "inspa:window-theme" && m.theme !== getAppearance()) setAppearance(m.theme);
        if (m.type === "inspa:window-library") showInLibrary(m.component);
        if (m.type === "inspa:window-update") {
          (window as { __INSPA_UPDATE_READY__?: unknown }).__INSPA_UPDATE_READY__ = m.ready;
          window.dispatchEvent(new Event(UPDATE_READY_EVENT));
        }
      }),
    ];
    const themed = new MutationObserver(() => link.send({ type: "inspa:tab-theme", theme: getAppearance() }));
    themed.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    const onKey = (e: KeyboardEvent) => {
      const key = tabKeyOf(e);
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      link.send({ type: "inspa:tab-key", key });
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      for (const off of offs) off();
      themed.disconnect();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [link, store, runs]);
}
