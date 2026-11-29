// @vitest-environment jsdom
/**
 * #1729, on the fiber shape React really builds: the app-rsc fixture's /classes page (Next 15, React 19,
 * App Router) with `<Providers>{children}</Providers>` in the root layout and the build plugin installed,
 * recorded by packages/next/test/record-rsc-fibers.mjs. The page's DOM is rebuilt from the recorded host
 * fibers with the plugin's stamps, and the plugin page's usage pass (./plugin-usage.ts) runs over it.
 *
 * What was wrong: an element with no `data-inspa-src` of its own was given the usage of the nearest
 * client component above it, which for a Server Component's element is the `<Providers>` that only passes
 * it through (`app/layout.tsx:14:9`), and for KeyedList's `<Wrapper>` is the `<KeyedList>` on the page.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { COMPONENT_ATTRIBUTE, SRC_ATTRIBUTE, USAGE_ATTRIBUTE, USAGE_OF_ATTRIBUTE } from "../constants.js";
import { describeElement, findStamped, whyNotStamped } from "../element.js";
import { installRuntimeStamper, pluginUsageReader, type RuntimeStamper } from "./index.js";

interface Recorded {
  id: number;
  tag: number;
  type: string | null;
  props: Record<string, string>;
  return: number | null;
  owner: number | { server: string } | "unrecorded" | null;
}
interface Recording {
  next: string;
  react: string;
  targets: Record<string, number>;
  fibers: Recorded[];
}

const recording = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "test", "fixtures", "next15-rsc-providers.json"), "utf8")) as Recording;
const PROVIDERS = "app/layout.tsx:14:9";

interface Fiber {
  tag: number;
  type: unknown;
  memoizedProps: Record<string, string>;
  stateNode: Element | null;
  return: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
  _debugOwner: unknown;
}

/** The recorded fibers as objects, and the page's DOM built from its host fibers, with the stamps the plugin wrote in the HTML. */
function replay(): Map<string, Element> {
  const named = (name: string | null) => {
    if (name === null) return null;
    const fn = function () {};
    Object.defineProperty(fn, "name", { value: name });
    return fn;
  };
  const fibers = recording.fibers.map(
    (r): Fiber => ({ tag: r.tag, type: r.tag === 5 ? r.type : named(r.type), memoizedProps: r.props, stateNode: null, return: null, child: null, sibling: null, alternate: null, _debugOwner: null }),
  );
  recording.fibers.forEach((r, i) => {
    const fiber = fibers[i]!;
    fiber.return = r.return === null ? null : fibers[r.return]!;
    fiber._debugOwner = typeof r.owner === "number" ? fibers[r.owner] : r.owner && typeof r.owner === "object" ? { name: r.owner.server, env: "Server", key: null, owner: null } : null;
    if (fiber.return) {
      fiber.sibling = fiber.return.child;
      fiber.return.child = fiber;
    }
  });
  // Parents first, so that each host element goes into its nearest host above.
  const depth = (f: Fiber) => {
    let n = 0;
    for (let p = f.return; p; p = p.return) n++;
    return n;
  };
  for (const fiber of [...fibers].sort((a, b) => depth(a) - depth(b))) {
    if (fiber.tag !== 5 || typeof fiber.type !== "string") continue;
    const el = document.createElement(fiber.type);
    for (const [name, value] of Object.entries(fiber.memoizedProps)) el.setAttribute(name === "className" ? "class" : name, value);
    (el as unknown as Record<string, unknown>)["__reactFiber$rec"] = fiber;
    (el as unknown as Record<string, unknown>)["__reactProps$rec"] = fiber.memoizedProps;
    fiber.stateNode = el;
    let parent = fiber.return;
    while (parent && !(parent.tag === 5 && parent.stateNode)) parent = parent.return;
    (parent?.stateNode ?? document.body).append(el);
  }
  const targets = new Map<string, Element>();
  for (const [selector, id] of Object.entries(recording.targets)) targets.set(selector, fibers[id]!.stateNode!);
  return targets;
}

let stamper: RuntimeStamper | undefined;
afterEach(() => {
  stamper?.dispose();
  stamper = undefined;
  document.body.innerHTML = "";
});

function stampedPage(): Map<string, Element> {
  const targets = replay();
  // As ../features/runtime-source.ts installs it on a page the plugin stamped.
  stamper = installRuntimeStamper(document, { readers: [pluginUsageReader], root: ".", makeHook: false });
  return targets;
}

describe(`#1729 on the recorded fibers of Next ${recording.next} / React ${recording.react}, with <Providers> around the pages`, () => {
  it("the recording has the shape of the bug: a client <Providers> above the page's Server Component elements", () => {
    const providers = recording.fibers.find((f) => f.type === "Providers")!;
    expect(providers.props[USAGE_ATTRIBUTE]).toBe(PROVIDERS);
    expect(providers.owner).toEqual({ server: "RootLayout" });
    const h2 = recording.fibers[recording.targets["h2.dynamic-tag"]!]!;
    expect(h2.owner).toEqual({ server: "ClassesPage" });
    const above: string[] = [];
    for (let at = h2.return; at !== null; at = recording.fibers[at]!.return) above.push(recording.fibers[at]!.type ?? "");
    expect(above).toContain("Providers");
  });

  it("no element of the page is given the usage of <Providers>", () => {
    stampedPage();
    const atProviders = Array.from(document.querySelectorAll(`[${SRC_ATTRIBUTE}="${PROVIDERS}"]`)).map((el) => `<${el.tagName.toLowerCase()} class="${el.getAttribute("class")}">`);
    expect(atProviders).toEqual([]);
  });

  it("a tag chosen at run time keeps its own place, where the page writes <Heading> and <UI.Box>", () => {
    const t = stampedPage();
    for (const [selector, place] of [
      ["h2.dynamic-tag", "app/(desk)/classes/page.tsx:20:7"],
      ["div.member-tag", "app/(desk)/classes/page.tsx:21:7"],
    ] as const) {
      const el = t.get(selector)!;
      expect(el.getAttribute(USAGE_ATTRIBUTE), selector).toBe(place);
      expect(el.getAttribute(SRC_ATTRIBUTE), selector).toBe(place);
      expect(el.getAttribute(COMPONENT_ATTRIBUTE), selector).toBe("ClassesPage");
      expect(el.hasAttribute(USAGE_OF_ATTRIBUTE), selector).toBe(false);
      expect(findStamped(el), selector).toBe(el);
      expect(describeElement(el).usageOf, selector).toBeUndefined();
    }
  });

  it("KeyedList's <Wrapper> (a <section>) keeps its own place in KeyedList.tsx, not where the page uses <KeyedList>", () => {
    const section = stampedPage().get("section:has(> dl.keyed)")!;
    expect(section.getAttribute(SRC_ATTRIBUTE)).toBe("components/KeyedList.tsx:16:5");
    expect(section.getAttribute(COMPONENT_ATTRIBUTE)).toBe("KeyedList");
    expect(section.hasAttribute(USAGE_OF_ATTRIBUTE)).toBe(false);
    expect(findStamped(section)).toBe(section);
  });

  it("a Server Component's createElement() is left unlocated, and says why", () => {
    const p = stampedPage().get("p.created")!;
    expect(p.hasAttribute(SRC_ATTRIBUTE)).toBe(false);
    expect(findStamped(p)).toBeNull();
    expect(whyNotStamped(p)).toMatch(/cannot tell where this element is written.*cannot be selected/);
  });

  it("an element a package component renders with the usage handed down keeps being selected at that usage", () => {
    const t = stampedPage();
    expect(t.get("a.nav-link")!.getAttribute(SRC_ATTRIBUTE)).toBe("app/(desk)/layout.tsx:12:11");
    expect(t.get("a.nav-link")!.getAttribute(USAGE_OF_ATTRIBUTE)).toBe("LinkComponent");
    expect(t.get("a.list-as-link")!.getAttribute(SRC_ATTRIBUTE)).toBe("components/Wrappers.tsx:42:7");
    expect(t.get("img")!.getAttribute(SRC_ATTRIBUTE)).toBe("app/(desk)/classes/page.tsx:23:7");
    for (const selector of ["a.nav-link", "a.list-as-link", "img"]) expect(findStamped(t.get(selector)!), selector).toBe(t.get(selector));
  });

  it("the plugin's own stamps are not touched", () => {
    const t = stampedPage();
    expect(t.get("h1")!.getAttribute(SRC_ATTRIBUTE)).toBe("app/(desk)/classes/page.tsx:16:7");
    expect(t.get("p.forwarded")!.getAttribute(SRC_ATTRIBUTE)).toBe("components/Callout.tsx:6:10");
    expect(t.get("p.forwarded")!.getAttribute(USAGE_ATTRIBUTE)).toBe("app/(desk)/classes/page.tsx:22:7");
  });
});
