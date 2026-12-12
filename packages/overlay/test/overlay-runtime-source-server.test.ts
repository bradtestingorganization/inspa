// @vitest-environment jsdom
/**
 * An element a React Server Component made (#1530) cannot be selected without the build plugin
 * where its server stack cannot be mapped (anywhere but Next's App Router in development, #1372),
 * and pointing at it says so. The whole overlay on the
 * repo's real React 19 development build, with the page as the local proxy puts it together.
 *
 * On the client such an element was never a `jsxDEV` call: React made its fiber from the server's
 * payload, and its owner is the server's description of the component (`{ name, env: "Server" }`),
 * not a fiber. Here the element is made with `createElement` (which the capture does not see) and
 * its fiber is given such an owner, as the payload would.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import { STALE_NOTICE } from "../src/features/runtime-source.js";
import type { OverlayToUiMessage } from "../src/protocol.js";
import { installCapture, setSourceVersions } from "../src/runtime-source/index.js";
import { loadReact19 } from "../src/runtime-source/test/react19.mjs";
import { clearBundlerGlobals } from "../src/runtime-source/test/page-globals.js";

const ROOT = "/Users/dev/app";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const w = window as unknown as Record<string, unknown>;
let overlay: OverlayHandle | undefined;
let unmount: (() => void) | undefined;

// A capture of another file's test must not be replayed here, nor this one's there (`isolate: false`).
beforeEach(() => clearBundlerGlobals());

afterEach(() => {
  clearBundlerGlobals();
  unmount?.();
  overlay?.destroy();
  overlay = unmount = undefined;
  setSourceVersions(window, null);
  for (const key of [HOOK, "__INSPA__", "__INSPA_R19__", "webpackChunk_N_E", "TURBOPACK", "TURBOPACK_CHUNK_UPDATE_LISTENERS"]) delete w[key];
  document.body.innerHTML = "";
});

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
const over = (selector: string) => document.querySelector(selector)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
const notice = () => document.querySelector<HTMLElement>(`[data-inspa-overlay="stale"]`);
const shown = () => notice()?.style.display === "block";

it("a Server Component's element is marked, selects nothing, and pointing at it says why; a selectable element inside it does not", async () => {
  const capture = installCapture(window);
  w.__INSPA__ = { version: 1, root: ROOT, runtimeSource: true };
  const messages: OverlayToUiMessage[] = [];
  overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
  const lib = loadReact19(w[HOOK]);
  capture.wrap(lib.runtime, "webpack");
  const h = lib.React.createElement;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = lib.client.createRoot(container);
  // `#client` stands for an element that has a source (here the build plugin's stamp). `Tick` gives
  // a later commit that leaves the rest of the tree as it is (a re-render would reset the owners below).
  let tick: (n: number) => void = () => {};
  const React = lib.React as unknown as { useState<T>(v: T): [T, (n: T) => void] };
  function Tick() {
    const [n, set] = React.useState(0);
    tick = set;
    return h("span", { id: "tick" }, n);
  }
  lib.ReactDOM.flushSync(() =>
    root.render(
      h("main", { id: "server" }, h("h1", { id: "title" }, "Studio"), h("p", { id: "client", "data-inspa-src": "components/Board.tsx:4:5" }, "Board"), h(Tick)),
    ),
  );
  unmount = () => lib.ReactDOM.flushSync(() => root.unmount());

  for (const id of ["server", "title"]) {
    const el = document.getElementById(id)!;
    const fiber = (el as unknown as Record<string, Record<string, unknown>>)[Object.keys(el).find((k) => k.startsWith("__reactFiber$"))!]!;
    const owner = { name: "Page", env: "Server", key: null, owner: null };
    fiber._debugOwner = owner;
    if (fiber.alternate) (fiber.alternate as Record<string, unknown>)._debugOwner = owner;
  }
  lib.ReactDOM.flushSync(() => tick(1)); // the next commit is when the stamper looks again

  expect(document.getElementById("title")!.getAttribute("data-inspa-nosource")).toBe("server");
  expect(document.getElementById("server")!.getAttribute("data-inspa-nosource")).toBe("server");
  expect(document.getElementById("title")!.hasAttribute("data-inspa-src")).toBe(false);

  overlay.setMode(true);
  over("#title");
  await frame();
  expect(shown()).toBe(true);
  expect(notice()!.textContent).toContain(STALE_NOTICE.server);
  // Nothing to reload: the button is for out-of-date elements.
  expect(notice()!.querySelector<HTMLElement>(`button[data-inspa-overlay="stale-reload"]`)!.style.display).toBe("none");

  // A selectable element inside the server's `<main>`: the notice goes.
  over("#client");
  await frame();
  expect(shown()).toBe(false);

  // An out-of-date element of a Client Component inside the server's `<main>` (QA on PR #1629): it is out of
  // date, with the reload, not the server's.
  const old = document.createElement("p");
  old.id = "old";
  old.setAttribute("data-inspa-stale", "src");
  document.getElementById("server")!.appendChild(old);
  over("#old");
  await frame();
  expect(shown()).toBe(true);
  expect(notice()!.textContent).toContain(STALE_NOTICE.src);
  expect(notice()!.querySelector<HTMLElement>(`button[data-inspa-overlay="stale-reload"]`)!.style.display).toBe("block");
  old.remove();
  over("#client");
  await frame();

  // A click on it selects nothing.
  const before = messages.filter((m) => m.type === "inspa:select").length;
  document.getElementById("title")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  const selects = messages.filter((m) => m.type === "inspa:select").slice(before) as (OverlayToUiMessage & { src?: string })[];
  expect(selects.every((m) => !m.src)).toBe(true);
});
