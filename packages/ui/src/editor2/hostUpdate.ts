/**
 * The SF-6 "update ready" banner's source (master doc › E12 Surfaces: banners by priority, update ready last). The
 * desktop shell's updater (apps/desktop, `updater.rs`) is what knows a new version is there; the page has no updater
 * permission and no event permission, so the shell tells it the one way that needs none: it evaluates
 *
 *   window.__INSPA_UPDATE_READY__ = true; window.dispatchEvent(new Event("inspa:update-ready"))
 *
 * in the window (and `false` plus the same event once it is installed or dismissed). The flag covers a page that loads
 * after the shell found the update; the event covers one already open. A browser tab never gets either: no banner.
 */
export const UPDATE_READY_EVENT = "inspa:update-ready";

type UpdateWindow = Pick<Window, "addEventListener" | "removeEventListener"> & { __INSPA_UPDATE_READY__?: unknown };

/** Whether the shell said an update is ready. */
export const updateReady = (win: UpdateWindow): boolean => win.__INSPA_UPDATE_READY__ === true;

/** Calls `on` with the shell's word now and on each change. Returns the unsubscribe. */
export function watchUpdateReady(on: (ready: boolean) => void, win: UpdateWindow = window): () => void {
  const read = () => on(updateReady(win));
  read();
  win.addEventListener(UPDATE_READY_EVENT, read);
  return () => win.removeEventListener(UPDATE_READY_EVENT, read);
}
