// @vitest-environment jsdom
/**
 * The overlay waits for React to hydrate `document` before it adds its layer to <html> (#1630).
 * Against the real React 18.3.1 development build committed under ./runtime-source/test/fixtures
 * (see react18-real.test.ts there for where it comes from).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { documentRootState, guardLayer, keepLayerOutUntilHydrated, SETTLE_MS, whenDocumentHydrated } from "./hydration.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "runtime-source", "test", "fixtures", "react-18.3.1");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

interface React18 {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown;
}
interface ReactDOM18 {
  hydrateRoot(container: Document | Element, element: unknown, options?: { onRecoverableError?: (err: unknown) => void }): { unmount(): void };
  createRoot(container: Element): { render(element: unknown): void; unmount(): void };
}

function loadReact18(): { React: React18; ReactDOM: ReactDOM18 } {
  const w = window as unknown as { React?: React18; ReactDOM?: ReactDOM18 };
  delete w.React;
  delete w.ReactDOM;
  const umd = (code: string) => new Function("exports", "module", "define", "require", code).call(window, undefined, undefined, undefined, undefined);
  umd(fixture("react.development.js"));
  umd(fixture("react-dom.development.js"));
  return { React: w.React!, ReactDOM: w.ReactDOM! };
}

/** What a Remix 2 layout renders and its server sent: <html> with <head> and <body>. */
const SERVER_HTML = '<head><meta charset="utf-8"><title>Studio</title></head><body><h1>Projects</h1></body>';

function app(React: React18) {
  const h = React.createElement;
  return h("html", null, h("head", null, h("meta", { charSet: "utf-8" }), h("title", null, "Studio")), h("body", null, h("h1", null, "Projects")));
}

/** The overlay's layer, as installOverlay adds it: the last child of <html>. */
function addLayer(): void {
  const layer = document.createElement("div");
  layer.setAttribute("data-inspa-overlay", "");
  document.documentElement.appendChild(layer);
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const roots: { unmount(): void }[] = [];
const silenced = console.error;

afterEach(() => {
  for (const root of roots.splice(0)) root.unmount();
  console.error = silenced;
  for (const key of Object.keys(document)) if (key.startsWith("__react")) delete (document as unknown as Record<string, unknown>)[key];
  // Unmounting a root on `document` takes <html> with it. Put back an empty page with its <head> and <body>: this
  // file runs in the `packages` project's shared document (`isolate: false`), and an <html> with no <body> left
  // `document.body` null for whichever file ran next in the worker (#322: overlay-runtime-source-server.test.ts
  // failed on `document.body.appendChild` after this file, with --sequence.shuffle --sequence.seed=3).
  if (!document.documentElement) document.appendChild(document.createElement("html"));
  document.documentElement.innerHTML = "<head></head><body></body>";
});

function hydrate(ReactDOM: ReactDOM18, React: React18, fresh = true): unknown[] {
  const errors: unknown[] = [];
  console.error = () => {}; // React's own dev warnings; the recoverable errors are what counts
  if (fresh) document.documentElement.innerHTML = SERVER_HTML;
  roots.push(ReactDOM.hydrateRoot(document, app(React), { onRecoverableError: (err) => errors.push(err) }));
  return errors;
}

describe("whenDocumentHydrated (React 18 hydrating document)", () => {
  it("a layer added to <html> while React hydrates makes it throw the server HTML away", async () => {
    const { React, ReactDOM } = loadReact18();
    const errors = hydrate(ReactDOM, React);
    addLayer(); // what the overlay did on Remix 2 before #1630
    await settle(100);
    expect(errors.length).toBeGreaterThan(0);
    expect(String(errors[0])).toMatch(/hydrat/i);
  });

  it("waits for the hydration to commit, so the layer added afterwards breaks nothing", async () => {
    const { React, ReactDOM } = loadReact18();
    const errors = hydrate(ReactDOM, React);
    expect(documentRootState(document)).toBe("hydrating");
    await whenDocumentHydrated(window, 5000);
    expect(documentRootState(document)).toBe("done");
    addLayer();
    await settle(100);
    expect(errors).toEqual([]);
    expect(document.querySelector("[data-inspa-overlay]")).not.toBeNull();
    expect(document.querySelector("h1")?.textContent).toBe("Projects");
  });

  it("a hydration that starts after the layer went in: the guard takes it out until React has committed", async () => {
    // Remix 2's dev server, first load: the entry is imported after the page's load event.
    const { React, ReactDOM } = loadReact18();
    document.documentElement.innerHTML = SERVER_HTML;
    const disarm = guardLayer(window, 5000);
    addLayer();
    const errors = hydrate(ReactDOM, React, false);
    expect(document.querySelector("[data-inspa-overlay]")).toBeNull(); // taken out inside hydrateRoot
    await settle(150);
    expect(errors).toEqual([]);
    expect(document.documentElement.lastElementChild?.hasAttribute("data-inspa-overlay")).toBe(true); // and back
    disarm();
  });

  it("keepLayerOutUntilHydrated: the overlay installs at once, its layer leaves <html> until React has committed", async () => {
    // The plugin's and the proxy's client: installOverlay() first (its hooks must precede the app's
    // first fetch), then this, then the app's module calls hydrateRoot(document).
    const { React, ReactDOM } = loadReact18();
    document.documentElement.innerHTML = SERVER_HTML;
    addLayer();
    const back = keepLayerOutUntilHydrated(window, 5000);
    expect(document.querySelector("[data-inspa-overlay]")).toBeNull();
    const errors = hydrate(ReactDOM, React, false);
    await back;
    await settle(50);
    expect(errors).toEqual([]);
    expect(document.documentElement.lastElementChild?.hasAttribute("data-inspa-overlay")).toBe(true);
  });

  it("does not wait for an app rendered into an element", async () => {
    const { React, ReactDOM } = loadReact18();
    document.documentElement.innerHTML = '<head></head><body><div id="root"></div></body>';
    const root = ReactDOM.createRoot(document.getElementById("root")!);
    roots.push(root);
    root.render(React.createElement("p", null, "hi"));
    expect(documentRootState(document)).toBe("done");
    const t = Date.now();
    await whenDocumentHydrated(window, 5000);
    expect(Date.now() - t).toBeLessThan(SETTLE_MS);
  });

  it("with no React root at all, gives up waiting once the page has loaded", async () => {
    document.documentElement.innerHTML = "<head></head><body><p>static</p></body>";
    expect(documentRootState(document)).toBe("none");
    await whenDocumentHydrated(window, 5000); // jsdom's document is complete: no wait beyond a check
  });
});
