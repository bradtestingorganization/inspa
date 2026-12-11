/**
 * Hot updates in a Next app with `@inspa/next` (FR-8 part 3, #950). The overlay forgets the errors it has posted when
 * it hears `inspa:hot-update` (overlay/features/frame-error.ts), so a page that still throws after an edit says so
 * again; the Vite plugin fires that event on `vite:afterUpdate`, the proxy from the dev server's socket. Next gives a
 * page no such event, and webpack's and Turbopack's HMR runtimes differ, but both apply a component edit the same way:
 * React Refresh's `performReactRefresh` calls `scheduleRefresh(root, update)` on each renderer it found on
 * `__REACT_DEVTOOLS_GLOBAL_HOOK__` (next/dist/compiled/react-refresh/cjs/react-refresh-runtime.development.js,
 * `helpersByRendererID` filled from `hook.inject` and `hook.renderers`). Those are the very objects in
 * `hook.renderers`, and the property is read at call time, so wrapping it hears every Fast Refresh.
 *
 * The event fires *before* the original: react-dom's `scheduleRefresh` re-renders synchronously (`flushSyncWork`),
 * so an error the new code throws is thrown inside the call, and the overlay must have forgotten it by then.
 *
 * Not heard: an edit Next applies without React Refresh (a server component's `serverComponentChanges` refetch in the
 * App Router) and a full reload (which starts the overlay over anyway).
 */

/** The overlay's hot-update event (`HOT_UPDATE_EVENT` in @inspa/overlay's style-sync.ts; a test keeps them equal). */
export const HOT_UPDATE_EVENT = "inspa:hot-update";

const WRAPPED = Symbol.for("inspa.fastRefreshWrapped");

interface RendererInternals {
  scheduleRefresh?: ((...args: unknown[]) => unknown) & { [WRAPPED]?: true };
}

interface DevtoolsHook {
  renderers?: Map<unknown, RendererInternals>;
  inject?: ((internals: RendererInternals) => unknown) & { [WRAPPED]?: true };
}

function wrapRenderer(internals: RendererInternals | undefined, onRefresh: () => void): void {
  const original = internals?.scheduleRefresh;
  if (!internals || typeof original !== "function" || original[WRAPPED]) return;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    try {
      onRefresh();
    } catch {
      // Nothing the overlay does may stop the app's refresh.
    }
    return original.apply(this, args);
  } as NonNullable<RendererInternals["scheduleRefresh"]>;
  wrapped[WRAPPED] = true;
  internals.scheduleRefresh = wrapped;
}

/**
 * Calls `onRefresh` right before React Refresh re-renders with new code, for the renderers already on the devtools
 * hook and any injected later. Returns false when the page has no hook (production, or React Refresh is not in use).
 */
export function watchFastRefresh(win: Window, onRefresh: () => void): boolean {
  const hook = (win as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: DevtoolsHook }).__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (!hook || !(hook.renderers instanceof Map)) return false;
  for (const internals of hook.renderers.values()) wrapRenderer(internals, onRefresh);
  const inject = hook.inject;
  if (typeof inject === "function" && !inject[WRAPPED]) {
    const wrappedInject = function (this: unknown, internals: RendererInternals) {
      const id = inject.call(this, internals);
      wrapRenderer(internals, onRefresh);
      return id;
    } as NonNullable<DevtoolsHook["inject"]>;
    wrappedInject[WRAPPED] = true;
    hook.inject = wrappedInject;
  }
  return true;
}

/** `watchFastRefresh`, firing the overlay's `inspa:hot-update` on the window. */
export function fireHotUpdateOnFastRefresh(win: Window): boolean {
  return watchFastRefresh(win, () => win.dispatchEvent(new Event(HOT_UPDATE_EVENT)));
}
