/**
 * Hot updates in a Next app with `@inspa/next` (FR-8 part 3, #950). The overlay forgets the errors it has posted when
 * it hears `inspa:hot-update` (overlay/features/frame-error.ts), so a page that still throws after an edit says so
 * again; the Vite plugin fires that event on `vite:afterUpdate`, the proxy from the dev server's socket. Next gives a
 * page no such event, so the overlay listens to Next's own Fast Refresh glue instead.
 *
 * Next's client runtime sets `self.$RefreshHelpers$` (next/dist/compiled/@next/react-refresh-utils/dist/runtime.js),
 * and each React Refresh boundary module that is re-run by a hot update calls `self.$RefreshHelpers$.scheduleUpdate()`
 * (dist/internal/ReactRefreshModule.runtime.js), reading the property at call time. `scheduleUpdate` then runs React
 * Refresh's `performReactRefresh` on a later tick, or once the HMR status is idle (dist/internal/helpers.js), and
 * react-dom re-renders synchronously inside it. Wrapping `scheduleUpdate` therefore fires the event after the new code
 * is in and before React re-renders with it: an error the new code throws is news to the overlay.
 *
 * Checked against Next 15.5.29's published dist, with `next dev` (webpack) and `next dev --turbopack`. Not heard: an
 * edit Next applies without React Refresh (a server component's refetch in the App Router) and a full reload (Next's
 * own after a root render error; it starts the overlay over anyway). React's devtools hook is no way in: without the
 * devtools extension, React Refresh keeps the renderers to itself (`hook.renderers` stays empty).
 */

/** The overlay's hot-update event (`HOT_UPDATE_EVENT` in @inspa/overlay's style-sync.ts; a test keeps them equal). */
export const HOT_UPDATE_EVENT = "inspa:hot-update";

const WRAPPED = Symbol.for("inspa.fastRefreshWrapped");

type ScheduleUpdate = ((...args: unknown[]) => unknown) & { [WRAPPED]?: true };

interface RefreshHelpers {
  scheduleUpdate?: ScheduleUpdate;
}

/**
 * Calls `onRefresh` each time Next schedules a Fast Refresh, before React re-renders with the new code. Returns false
 * when the page has no Next Fast Refresh (production, or not a Next dev page). Wrapping twice calls `onRefresh` once.
 */
export function watchFastRefresh(win: Window, onRefresh: () => void): boolean {
  const helpers = (win as unknown as { $RefreshHelpers$?: RefreshHelpers }).$RefreshHelpers$;
  const original = helpers?.scheduleUpdate;
  if (!helpers || typeof original !== "function") return false;
  if (original[WRAPPED]) return true;
  const wrapped: ScheduleUpdate = function (this: unknown, ...args: unknown[]) {
    try {
      onRefresh();
    } catch {
      // Nothing the overlay does may stop the app's refresh.
    }
    return original.apply(this, args);
  };
  wrapped[WRAPPED] = true;
  helpers.scheduleUpdate = wrapped;
  return true;
}

/** `watchFastRefresh`, firing the overlay's `inspa:hot-update` on the window. */
export function fireHotUpdateOnFastRefresh(win: Window): boolean {
  return watchFastRefresh(win, () => win.dispatchEvent(new Event(HOT_UPDATE_EVENT)));
}
