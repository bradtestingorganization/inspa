/**
 * Wait for React to finish hydrating `document` before the overlay adds its layer (#1630).
 *
 * The overlay puts its layer in `<html>`, after `<body>`. React 18 hydrating the whole document
 * (`hydrateRoot(document, ...)`: Remix 2, React Router 7 on React 18, hand-written SSR) checks that
 * `<html>` has nothing after the `<body>` it rendered, and on finding the layer throws the server HTML
 * away and renders the page again on the client, with a console full of hydration errors (and the
 * layer is gone with it). React 19 tolerates the extra node, an app rendered into a `<div>` never sees
 * it, and in every case the page hydrates in the first moments after its scripts ran. So:
 *
 * - React has a root on `document` that is still dehydrated: wait until it commits.
 * - React has a root on an element inside `<body>` (an ordinary client app), or on `document` and it
 *   has committed: go now.
 * - No root yet: wait for the document to be parsed (the app's module scripts have run then), then
 *   until the page has loaded or `SETTLE_MS` passed since, whichever is first, checking again on the
 *   way: a framework that imports its entry dynamically calls `hydrateRoot` a little after parsing.
 * - Never longer than `timeoutMs`: the overlay must come up even if the guess is wrong.
 *
 * The guess can be wrong: a Remix 2 dev server's first load imports the entry after the page's `load`
 * event. So once it resolves, a guard stays armed for `GUARD_MS`: React creates its root on
 * `document` and adds its event listeners to it synchronously inside `hydrateRoot`, before it renders
 * anything. The guard wraps `document.addEventListener`; when it sees a root on `document` that is
 * still dehydrated, it takes the overlay's layer out of `<html>` there and then, and puts it back
 * once the hydration has committed.
 *
 * It reads one React-internal field (`FiberRoot.current.memoizedState.isDehydrated`, the same in
 * React 18 and 19); anything unexpected there counts as "done".
 */

/** Longest wait for a page with no React root, after it has been parsed. */
export const SETTLE_MS = 300;
/** How long the guard stays armed after the overlay may go in. */
export const GUARD_MS = 30_000;
/** The attribute on the overlay's layer (./constants.ts `OVERLAY_ATTRIBUTE`). */
const LAYER_ATTRIBUTE = "data-inspa-overlay";
/** How often the state is checked. */
const TICK_MS = 16;

type RootState = "none" | "hydrating" | "done";

function containerKey(node: object): string | undefined {
  return Object.keys(node).find((k) => k.startsWith("__reactContainer$"));
}

/** Where React stands with this document: no root seen, hydrating `document`, or nothing to wait for. */
export function documentRootState(doc: Document): RootState {
  const key = containerKey(doc);
  if (key) {
    try {
      const fiber = (doc as unknown as Record<string, { stateNode?: { current?: { memoizedState?: { isDehydrated?: unknown } } } }>)[key];
      return fiber?.stateNode?.current?.memoizedState?.isDehydrated === true ? "hydrating" : "done";
    } catch {
      return "done";
    }
  }
  // A client app's root (`createRoot(#root)`): the layer in <html> is none of its business.
  const body = doc.body;
  if (body) {
    if (containerKey(body)) return "done";
    for (const child of Array.from(body.children)) {
      if (containerKey(child)) return "done";
      for (const grand of Array.from(child.children)) if (containerKey(grand)) return "done";
    }
  }
  return "none";
}

/** Resolves when the overlay can add its layer without breaking React's hydration of `document`. */
export function whenDocumentHydrated(win: Window = window, timeoutMs = 10_000): Promise<void> {
  const doc = win.document;
  const started = Date.now();
  let parsedAt = doc.readyState === "loading" ? null : started;
  let loaded = doc.readyState === "complete";
  return new Promise((resolve) => {
    const onParsed = () => (parsedAt ??= Date.now());
    const onLoad = () => (loaded = true);
    if (parsedAt === null) doc.addEventListener("DOMContentLoaded", onParsed, { once: true });
    if (!loaded) win.addEventListener("load", onLoad, { once: true });
    const finish = () => {
      doc.removeEventListener("DOMContentLoaded", onParsed);
      win.removeEventListener("load", onLoad);
      resolve();
    };
    const tick = () => {
      const now = Date.now();
      const state = documentRootState(doc);
      if (state === "done" || now - started >= timeoutMs) {
        // A root of React's is already there, or out of time: only a page with no root yet needs the guard.
        if (state === "none") guardLayer(win, timeoutMs);
        return finish();
      }
      if (state === "none" && parsedAt !== null && (loaded || now - parsedAt >= SETTLE_MS)) {
        guardLayer(win, timeoutMs);
        return finish();
      }
      win.setTimeout(tick, TICK_MS);
    };
    tick();
  });
}

/**
 * For `GUARD_MS`: if React starts hydrating `document`, take the overlay's layer out of `<html>` until
 * the hydration has committed (at most `timeoutMs`). Returns a function that disarms it.
 */
export function guardLayer(win: Window = window, timeoutMs = 10_000): () => void {
  const doc = win.document;
  const own = Object.prototype.hasOwnProperty.call(doc, "addEventListener");
  const original = doc.addEventListener;
  let armed = true;
  const disarm = () => {
    if (!armed) return;
    armed = false;
    win.clearTimeout(timer);
    if (own) doc.addEventListener = original;
    else delete (doc as { addEventListener?: unknown }).addEventListener;
  };
  const hold = () => {
    const html = doc.documentElement;
    const layers = html ? Array.from(html.children).filter((el) => el.hasAttribute(LAYER_ATTRIBUTE)) : [];
    // No layer in <html> yet: stay armed for the moment it goes in.
    if (!layers.length) return;
    disarm();
    for (const layer of layers) layer.remove();
    const started = Date.now();
    const back = () => {
      if (documentRootState(doc) === "hydrating" && Date.now() - started < timeoutMs) {
        win.setTimeout(back, TICK_MS);
        return;
      }
      const root = doc.documentElement;
      if (root) for (const layer of layers) if (!layer.isConnected) root.appendChild(layer);
    };
    win.setTimeout(back, TICK_MS);
  };
  doc.addEventListener = function (this: Document, ...args: Parameters<Document["addEventListener"]>) {
    if (armed && documentRootState(doc) === "hydrating") hold();
    return original.apply(this, args);
  } as Document["addEventListener"];
  const timer = win.setTimeout(disarm, GUARD_MS);
  return disarm;
}

/**
 * Called right after `installOverlay()`: takes the overlay's layer out of `<html>` now and puts it
 * back once `whenDocumentHydrated` resolves. The overlay itself (its listeners, the request-state
 * hooks that must be in place before the app's first fetch) is installed at once; only the one node
 * React's hydration of `document` would trip over waits. Resolves when the layer is back.
 */
export function keepLayerOutUntilHydrated(win: Window = window, timeoutMs = 10_000): Promise<void> {
  const doc = win.document;
  const html = doc.documentElement;
  const layers = html ? Array.from(html.children).filter((el) => el.hasAttribute(LAYER_ATTRIBUTE)) : [];
  for (const layer of layers) layer.remove();
  const started = Date.now();
  return whenDocumentHydrated(win, timeoutMs).then(
    () =>
      new Promise<void>((resolve) => {
        // On a later task, and not while a hydration of `document` that began meanwhile is running.
        const put = () => {
          if (documentRootState(doc) === "hydrating" && Date.now() - started < timeoutMs) {
            win.setTimeout(put, TICK_MS);
            return;
          }
          const root = doc.documentElement;
          if (root) for (const layer of layers) if (!layer.isConnected) root.appendChild(layer);
          resolve();
        };
        win.setTimeout(put, 0);
      }),
  );
}
