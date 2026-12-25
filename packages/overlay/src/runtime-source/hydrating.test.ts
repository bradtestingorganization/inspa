// @vitest-environment jsdom
/**
 * A page React has not finished hydrating gets no stamps (real React 19, development build): React puts its fibers on
 * the server's elements as it goes, and when something it needs is not there yet (Next.js: a part of the page still on
 * its way) it drops that attempt and compares every element again later. A stamp written in between is reported as
 * "some attributes of the server rendered HTML didn't match".
 */
import { afterEach, describe, expect, it } from "vitest";
import { installRuntimeStamper, type RuntimeStamper, type SourceReader } from "./index.js";
import { loadReact19 } from "./test/react19.mjs";

const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const win = window as unknown as Record<string, unknown>;
/** Knows a source for every element, so whatever the stamper looks at is stamped. */
const reader: SourceReader = { read: () => ({ file: "src/Page.tsx", line: 1, column: 1, component: "Page" }) } as unknown as SourceReader;
const settle = () => new Promise((r) => setTimeout(r, 60));

let stamper: RuntimeStamper | null = null;
const done: (() => void)[] = [];
const silenced = console.error;
afterEach(() => {
  for (const end of done.splice(0)) end();
  stamper?.dispose();
  stamper = null;
  console.error = silenced;
  delete win[HOOK];
  document.body.innerHTML = "";
});

/** Hydrates a page whose last part arrives late; `meanwhile` runs after React's first attempt. Returns what React complained of. */
async function hydrateLate(makeHook: boolean, meanwhile: (react: ReturnType<typeof loadReact19>) => void): Promise<string[]> {
  const said: string[] = [];
  console.error = (...args: unknown[]) => void said.push(args.join(" "));
  delete win[HOOK];
  stamper = installRuntimeStamper(document, { readers: [reader], root: "/app", makeHook });
  const react = loadReact19(win[HOOK]);
  const { React, client } = react;
  document.body.innerHTML = '<div id="app"><header><svg></svg></header><p>Late</p></div>';
  let arrive = () => {};
  const late = new Promise<string>((r) => (arrive = () => r("Late")));
  const Late = () => React.createElement("p", null, React.use(late));
  const app = React.createElement(React.Fragment, null, React.createElement("header", null, React.createElement("svg")), React.createElement(Late));
  const root = client.hydrateRoot(document.getElementById("app"), app, { onRecoverableError: (e: unknown) => said.push(String(e)) });
  done.push(() => root.unmount());
  await settle();
  expect(Object.keys(document.querySelector("svg")!).some((k) => k.startsWith("__reactFiber$"))).toBe(true);
  meanwhile(react);
  await settle();
  arrive();
  await settle();
  return said;
}

describe("a page whose hydration React had to start again", () => {
  it("is not stamped until that hydration commits, even after another root on the page has committed", async () => {
    const said = await hydrateLate(true, ({ React, client }) => {
      const other = document.body.appendChild(document.createElement("div")); // Next.js' own error window is such a root
      const root = client.createRoot(other);
      done.push(() => root.unmount());
      root.render(React.createElement("i"));
      stamper!.stamp();
      setTimeout(() => stamper!.stamp(), 30);
    });
    expect(said).toEqual([]);
    expect(stamper!.mode).toBe("hook");
    expect(document.querySelector("svg")!.getAttribute("data-inspa-src")).toBe("src/Page.tsx:1:1");
  });

  it("is not stamped while it is only watched through the DOM", async () => {
    const said = await hydrateLate(false, () => {
      stamper!.stamp();
      expect(document.querySelector("svg")!.hasAttribute("data-inspa-src")).toBe(false);
    });
    expect(said).toEqual([]);
    stamper!.stamp();
    expect(document.querySelector("svg")!.getAttribute("data-inspa-src")).toBe("src/Page.tsx:1:1");
  });
});
