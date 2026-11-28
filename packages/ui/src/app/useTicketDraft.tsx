import { type RefObject, useState } from "react";
import type { InspaApi, SessionInfo } from "../api.js";
import type { CheckItem } from "../designCheckModel.js";
import type { OmnibarLevel } from "../palette/omnibar.js";
import type { Selection } from "../protocol.js";
import { useViewApi } from "../stores/viewStore.js";
import { findingsFor, TicketDraftSheet, type Tickets, type TicketSubject } from "../TicketDraft.js";
import { type ViewportId, viewportPreset } from "../viewport.js";
import type { ShortcutHandlers } from "./dispatch.js";

/**
 * Tickets (#1359, ui-revamp §11.5, ../TicketDraft.tsx): the open draft, the screen's design check
 * items for its findings, and the one way to open a draft (the omnibar's row 2, `T` and the wheel).
 */
export function useTicketDraft({
  api,
  tickets,
  selection,
  viewport,
  iframeRef,
  route,
  theme,
  dataState,
  session,
  singleCanvas,
  routeField,
  view,
}: {
  api: InspaApi;
  /** The remembered issues (`useTickets`). */
  tickets: Tickets;
  selection: Selection | null;
  viewport: ViewportId;
  /** The single canvas's frame. */
  iframeRef: RefObject<HTMLIFrameElement | null>;
  route: string | null;
  theme: string | null;
  dataState: string | null;
  session: SessionInfo | null;
  /** One canvas frame (not Breakpoints mode) of a known app. */
  singleCanvas: boolean;
  routeField: () => { route?: string };
  /** The live app, or the options board over it. */
  view: "app" | "board";
}) {
  const [ticketFor, setTicketFor] = useState<TicketSubject | null>(null);
  /** The open menu (the omnibar or the cheat sheet) is read when a key arrives, so opening one renders nothing here (#15). */
  const viewApi = useViewApi();
  const [checkItems, setCheckItems] = useState<CheckItem[] | null>(null);
  // ── Tickets (#1359, ui-revamp §11.5): the omnibar's row 2, `T` and the wheel open one draft. ──
  const openTicket = (text: string, level: OmnibarLevel) => {
    const el = level === "element" ? selection : null;
    const vp = viewportPreset(viewport);
    const shoot = api.exportImage;
    const frame = iframeRef.current;
    const size = frame && frame.clientWidth >= 50 && frame.clientHeight >= 50 ? { width: frame.clientWidth, height: frame.clientHeight } : {};
    tickets.check();
    setTicketFor({
      title: text,
      ...(el ? { element: { src: el.usage ?? el.src, tag: el.tag, ...(el.component ? { component: el.component } : {}) } } : {}),
      ...(level !== "session" && route
        ? { screen: { route, ...(vp ? { viewport: vp.width ? `${vp.label} ${vp.width}` : vp.label } : {}), ...(theme ? { theme } : {}), ...(dataState ? { dataState } : {}) } }
        : {}),
      // An element's own findings; the screen's for a screen ticket; none are known for the session.
      ...(level !== "session" && checkItems ? { findings: findingsFor(checkItems, el ? el.src : undefined) } : {}),
      ...(session ? { session: { id: session.id, name: session.name } } : {}),
      ...(shoot && level !== "session" && singleCanvas
        ? { shot: () => shoot({ scale: 1, ...routeField(), ...size, ...(el ? { src: el.src, ...(el.usage ? { usage: el.usage } : {}) } : {}) }) }
        : {}),
    });
  };
  /** T and Q are letters in an open menu or list (typeahead), and do nothing under a sheet or on the options board. */
  const verbKeysOn = () => view === "app" && !viewApi.getState().menu && !ticketFor && !document.activeElement?.closest("[role=menu], [role=listbox]");
  const sheet = ticketFor && (
    <TicketDraftSheet
      subject={ticketFor}
      unavailable={tickets.unavailable}
      {...(tickets.create
        ? { onCreate: (draft) => tickets.create!(draft, { ...(ticketFor.session?.id ? { session: ticketFor.session.id } : {}), ...(ticketFor.screen ? { route: ticketFor.screen.route } : {}) }) }
        : {})}
      onClose={() => setTicketFor(null)}
    />
  );
  const shortcuts = {
    ticket: () => {
      // Tickets (#1359): T drafts a ticket from the selection, or from the screen with nothing selected.
      if (!verbKeysOn()) return false;
      openTicket("", selection ? "element" : "screen");
      return true;
    },
  } satisfies ShortcutHandlers;
  return { checkItems, setCheckItems, openTicket, verbKeysOn, sheet, shortcuts };
}
