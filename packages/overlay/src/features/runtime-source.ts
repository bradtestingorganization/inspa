/**
 * Where the page's source stamps come from (#1420), and the runtime lookup for pages without the
 * build plugin (../runtime-source, #1419).
 *
 * The stamps (`data-inspa-src` ...) are what makes an element selectable. They come from:
 * - `plugin`: the build plugin wrote them. Nothing is installed; the page is left as it is.
 * - `runtime`: the runtime stamper wrote them from what React knows. It is installed
 *   - at once when `window.__INSPA__.runtimeSource` is true (the local proxy's client module
 *     sets it, with `root`), early enough to hear React's commits through the DevTools hook;
 *   - else after the app's first render, when React has put elements on the page and none has a stamp.
 * - `none`: React rendered, the stamper is in, and still no element has a source (a production
 *   build, no project root, a React 19 page the runtime lookup cannot read: see `whyNoSource`),
 *   or a page that asked for the runtime lookup has no React at all. The overlay stays installed;
 *   it says why, once: in `inspa:source` (`detail`), in the console, and in a notice on the
 *   page while a select mode is on.
 *
 * React 19 (#1422) is `runtime` when the page came through the local proxy, which loads the
 * capture script before React (../runtime-source/react19). Its sources arrive a moment after the
 * render, once the module's source map is in, so the answer waits while the stamper says elements
 * are `pending`.
 *
 * ## Elements whose location went out of date (#1422)
 * After a hot update the runtime lookup gives no location for an element that was not drawn again
 * and whose file changed (../runtime-source/versions.ts): the stamper marks it `data-inspa-stale`
 * instead of stamping it. Pointing at one while a select mode is on shows why, with the one action
 * that fixes it: a button that reloads the page.
 *
 * ## Large pages (#1422)
 * On React 19 the lookup makes React record a stack for every element, and stamps every element in
 * each commit. Past `LARGE_PAGE_ELEMENTS` elements that is slow enough to say so, once, in the console.
 *
 * The UI hears it in `inspa:ready` (`source`, `react`) when the page is already rendered at
 * install, and in `inspa:source` otherwise or when it changes. A page of the build plugin whose
 * stamps are there at install gets no new message.
 */
import { ACCENT, NO_SOURCE_ATTRIBUTE, OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE, STALE_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION, type ReadyMessage, type SourceMessage, type StampSource } from "../protocol.js";
import { whyNotStamped } from "../element.js";
import { findBuildRoot, sourceRoot } from "../runtime-source/build-root.js";
import { browserName, isStackReadingBrowser, pageUserAgent, PLUGIN_READS_NO_STACK } from "../runtime-source/browser.js";
import {
  findReactFiber,
  installRuntimeStamper,
  MISS_REASONS,
  pluginUsageReader,
  reactMajor,
  type MissReason,
  type RuntimeStamper,
  type UnstampedCounts,
} from "../runtime-source/index.js";

/** How long after the page's `load` a page that asked for the runtime lookup may stay without React before it is `none`. */
export const NO_REACT_AFTER_MS = 1500;
/** At most one look at the page per this many ms while the answer is `none` (a later render may bring sources). */
const RECHECK_MS = 250;
/** How soon to look again while elements wait for a source map (React 19). */
const PENDING_RECHECK_MS = 50;
/** From this many elements on a React 19 page, the console says once what the runtime lookup costs (measured in the runtime-source-react19 decision record). */
export const LARGE_PAGE_ELEMENTS = 5000;
const LARGE_PAGE_CHECK_MS = 5000;

/** What pointing at an element with an out-of-date location says. One plain sentence and the action. */
export const STALE_NOTICE = {
  src: "This element was drawn before its file last changed, so Inspa cannot tell which line it is on now and it cannot be selected. Reload the preview to select it.",
  usage:
    "This component was drawn before the file that uses it last changed, so Inspa cannot tell which line it is used on now. Its own props cannot be edited until you reload the preview.",
  /** #1530: an element a Server Component made. Not out of date: there is nothing to reload. */
  server:
    "This element is rendered by a React Server Component, and without the Inspa build plugin Inspa can only select elements of Client Components. Add the build plugin (inspa init) to select it.",
} as const;
export const STALE_RELOAD_LABEL = "Reload preview";

/** The console's one line about a large React 19 page. */
export function largePageWarning(elements: number): string {
  return `This page has ${elements} elements. Without the Inspa build plugin, Inspa makes React 19 record where each element is written, and on a page this large that makes each render several times slower. Add the build plugin (inspa init) to avoid it.`;
}

export interface SourceLookup extends OverlayFeature {
  /** The fields `inspa:ready` carries: what is known right now. Changes after this call are posted as `inspa:source`. */
  ready(): Pick<ReadyMessage, "source" | "react">;
  /** True while elements on the page still wait for their source (React 19: a module's source map is loading). */
  pending(): boolean;
}

interface Answer {
  source: StampSource;
  react?: number;
  detail?: string;
}

interface Meta {
  root?: unknown;
  runtimeSource?: unknown;
}

const ADD_PLUGIN = "Add the Inspa build plugin (inspa init) to select elements here.";

/** Why a React 19 page has no element with a source, by the reason most of its elements have. */
const WHY_REACT_19: Record<MissReason, (react: number, userAgent: string) => string> = {
  "no-capture": (react) =>
    `This page runs React ${react}, and Inspa was not in the page before React started, which is how it finds source files on React 19 without the build plugin. ${ADD_PLUGIN}`,
  // Only React 19.0 makes elements without a stack: a page on 19.1 or later never gets this sentence (#1688).
  "no-stack": (react) =>
    `React ${react} recorded no stack for the elements on this page, which is how Inspa finds where they are written without the build plugin. React 19.0 records none (React 19.1 and later do): update React, or add the Inspa build plugin (inspa init), to select elements here.`,
  "unread-stack": (react, userAgent) =>
    `${browserName(userAgent)} does not give Inspa a stack it can read for this page's React ${react} elements, so Inspa cannot tell where they are written. ` +
    (isStackReadingBrowser(userAgent)
      ? PLUGIN_READS_NO_STACK
      : "Open this session in Chrome or Firefox, or add the Inspa build plugin (inspa init), to select elements here."),
  placeholder: (react) =>
    `React ${react} stopped recording where elements are written on this page, so Inspa cannot tell which source file they come from. ${ADD_PLUGIN}`,
  server: (react) =>
    `The elements on this page were made by React ${react} Server Components, which Inspa cannot trace to a source file without the build plugin yet. ${ADD_PLUGIN}`,
  "no-map": (react) =>
    `The development server sent no source maps for this page's modules, so Inspa cannot tell which source file a React ${react} element comes from. ${ADD_PLUGIN}`,
  "no-argument": (react) =>
    `This page's JSX compiler does not pass React ${react} the place each element is written, which is how Inspa finds source files on Next.js without the build plugin. ${ADD_PLUGIN}`,
  stale: (react) =>
    `The elements on this React ${react} page were drawn before their files last changed, so Inspa cannot tell which lines they are on now. Reload the preview to select elements; with the Inspa build plugin this does not happen.`,
};

/**
 * Why a page React rendered has no element with a source. One plain sentence each.
 * `unstamped` (React 19): the stamper's counts by reason; without it the reason is `no-capture`.
 */
export function whyNoSource(react: number | undefined, root: string | undefined, unstamped?: UnstampedCounts, userAgent: string = pageUserAgent()): string {
  if (react !== undefined && react >= 19 && root) {
    let most: MissReason = "no-capture";
    for (const reason of MISS_REASONS) if (unstamped && unstamped[reason] > (unstamped[most] ?? 0)) most = reason;
    return WHY_REACT_19[most](react, userAgent);
  }
  if (!root)
    return "Inspa was not told the project folder of this page, so it cannot tell which source file an element comes from. Nothing can be selected here.";
  if (react === undefined) {
    return "This page runs a production build of React, which does not record where elements come from. Open the app's development server to select elements.";
  }
  return `React recorded no source file inside ${root} for the elements on this page, so nothing can be selected here. Inspa reads the locations the JSX development transform adds; check that the app runs its development build from that folder.`;
}

const NO_REACT =
  "Inspa found no React development build on this page, so it cannot tell which source file an element comes from. Nothing can be selected here.";

export function installSourceLookup(ctx: OverlayContext): SourceLookup {
  const { win, doc, layer, post } = ctx;
  const meta = (): Meta => (win as unknown as { __INSPA__?: Meta }).__INSPA__ ?? {};
  const requested = meta().runtimeSource === true;
  let stamper: RuntimeStamper | null = requested ? installRuntimeStamper(doc) : null;
  /** On a page of the build plugin (#1611): gives the elements the plugin has no source for the usage that rendered them. */
  let usageStamper: RuntimeStamper | null = null;
  /** Why the element last pointed at cannot be selected (it has no source and no usage), or null. */
  let unplaced: string | null = null;
  let unplacedNotice: HTMLDivElement | null = null;
  let answer: Answer | null = null;
  /** What the UI was last told (a key of the answer), or null before `inspa:ready` went out. */
  let told: string | null = null;
  let readySent = false;
  let warned = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | null = null;
  let notice: HTMLDivElement | null = null;
  /** The out-of-date element last pointed at (it stays the notice's subject until another one, or none is left). */
  let staleKind: keyof typeof STALE_NOTICE | null = null;
  let staleNotice: HTMLDivElement | null = null;
  let staleText: HTMLSpanElement | null = null;
  let reloadButton: HTMLButtonElement | null = null;
  let largeTimer: ReturnType<typeof setInterval> | undefined;
  let largeWarned = false;

  // A deployed preview (#851): the folder its build ran in, once the proxy has said (../runtime-source/build-root.ts).
  const projectRoot = (): string | undefined => sourceRoot(meta() as { root?: unknown; buildRoot?: unknown });
  /** Asked the proxy where the page was built (once per page). */
  let askedBuildRoot = false;
  let seenRoot = projectRoot();

  const keyOf = (a: Answer | null) => (a ? `${a.source}|${a.react ?? ""}|${a.detail ?? ""}` : "");

  function announce(): void {
    if (!readySent || !answer || told === keyOf(answer)) return;
    told = keyOf(answer);
    const message: SourceMessage = { type: "inspa:source", version: PROTOCOL_VERSION, ...answer };
    post(message);
  }

  function settle(next: Answer): void {
    if (keyOf(next) === keyOf(answer)) return;
    answer = next;
    if (next.source === "none" && next.detail && !warned) {
      warned = true;
      (win as unknown as { console?: Console }).console?.warn(`[inspa] ${next.detail}`);
    }
    // `plugin` and `runtime` are final: the stamps are there. `none` is looked at again as the page changes.
    if (next.source !== "none") stop();
    // The plugin stamps what it compiles from the project. Everything else on its page (a component of
    // a sibling package or of node_modules, `createElement`) gets its usage from the fibers. The plugin's
    // locations are relative to the project already, so no root is needed: "." stands for it.
    if (next.source === "plugin" && !usageStamper && !disposed) {
      try {
        usageStamper = installRuntimeStamper(doc, { readers: [pluginUsageReader], root: ".", makeHook: false });
      } catch {
        usageStamper = null;
      }
    }
    announce();
    if (readySent) ctx.schedule(); // show or hide the notice
  }

  /** Look at the page: whose stamps does it have? `last`: stop waiting for React to show up. */
  function look(last = false): void {
    if (disposed) return;
    const fiber = findReactFiber(doc);
    const withReact = (source: StampSource, detail?: string): Answer => {
      const react = reactMajor(win, fiber);
      return { source, ...(react === undefined ? {} : { react }), ...(detail ? { detail } : {}) };
    };
    const root = projectRoot();
    // The project root arrived after the page rendered: what is there can be stamped now.
    if (stamper && root !== seenRoot) stamper.stamp();
    seenRoot = root;
    let first = doc.querySelector(`[${SRC_ATTRIBUTE}]`);
    if (!first && fiber && !stamper) {
      // React has rendered and nothing is stamped: there is no build plugin. Read the sources at run time.
      stamper = installRuntimeStamper(doc);
      first = doc.querySelector(`[${SRC_ATTRIBUTE}]`);
    }
    if (first) return settle(withReact(stamper?.owns(first) ? "runtime" : "plugin"));
    if (fiber) {
      const unstamped = stamper?.unstamped();
      if (unstamped && unstamped.pending > 0) {
        // React 19: the sources are on their way (a module's source map is loading). Not `none` yet.
        timer ??= setTimeout(() => {
          timer = undefined;
          look(last);
        }, PENDING_RECHECK_MS);
        return;
      }
      // No element is inside the project: a deployed preview built elsewhere may be (#851). Ask once, then look again.
      if (!askedBuildRoot && stamper) {
        askedBuildRoot = true;
        void findBuildRoot(win, doc).then((found) => {
          if (found && !disposed) look(last);
        });
      }
      return settle(withReact("none", whyNoSource(reactMajor(win, fiber), root, unstamped)));
    }
    if (last) settle({ source: "none", detail: NO_REACT });
  }

  function stop(): void {
    observer?.disconnect();
    observer = null;
    if (timer !== undefined) clearTimeout(timer);
    if (deadline !== undefined) clearTimeout(deadline);
    timer = deadline = undefined;
  }

  look();
  if (!answer || (answer as Answer).source === "none") {
    const Observer = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
    if (Observer) {
      observer = new Observer(() => {
        // The build plugin's stamps arrive with the render itself: say so before anything else reports that render.
        if (!answer && !stamper && doc.querySelector(`[${SRC_ATTRIBUTE}]`)) return look();
        // Everything else waits a turn: the stamper's own observer (and the rest of one render) goes first.
        timer ??= setTimeout(
          () => {
            timer = undefined;
            look();
          },
          answer ? RECHECK_MS : 0,
        );
      });
      observer.observe(doc, { childList: true, subtree: true });
    }
    if (requested) {
      const wait = () => {
        deadline = setTimeout(() => {
          deadline = undefined;
          if (!answer) look(true);
        }, NO_REACT_AFTER_MS);
      };
      if (doc.readyState === "complete") wait();
      else win.addEventListener("load", wait, { once: true });
    }
  }

  // Pointing at an element whose location is out of date.
  const onPoint = (event: Event): void => {
    if (disposed || ctx.mode === "off" || ctx.presenting) return;
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== "function" || target.closest(`[${OVERLAY_ATTRIBUTE}]`)) return;
    // An element with no source and no usage in the project (#1611): say why it cannot be selected.
    const why = whyNotStamped(target);
    if (why !== unplaced) {
      unplaced = why;
      ctx.schedule();
    }
    const el = target.closest(`[${STALE_ATTRIBUTE}]`);
    // A Server Component's element: only when it is the nearest element with or without a source (a Client Component
    // inside it is selectable, and an out-of-date one inside it is out of date, not the server's).
    const nearest = target.closest(`[${SRC_ATTRIBUTE}],[${NO_SOURCE_ATTRIBUTE}],[${STALE_ATTRIBUTE}]`);
    const server =
      nearest && !nearest.hasAttribute(SRC_ATTRIBUTE) && !nearest.hasAttribute(STALE_ATTRIBUTE) && nearest.getAttribute(NO_SOURCE_ATTRIBUTE) === "server";
    // Only its call site is out of date: say so on the element itself, not on everything inside it.
    const kind = server ? "server" : !el ? null : el.getAttribute(STALE_ATTRIBUTE) === "usage" ? (el === target || el === ctx.hovered ? "usage" : null) : "src";
    // An out-of-date element stays the notice's subject until another one; the Server Component notice is about the element pointed at only.
    if (kind === staleKind || (!kind && staleKind !== "server")) return;
    staleKind = kind;
    ctx.schedule();
  };
  doc.addEventListener("mouseover", onPoint, true);
  // The reload button is in the overlay, over the app. Its events are taken on the window, in the
  // capture phase: before the overlay's own pointer handling (which keeps clicks from the app while a
  // select mode is on) and before the app.
  const PRESS_EVENTS = ["click", "mousedown", "mouseup", "pointerdown", "pointerup"] as const;
  const onPress = (event: Event): void => {
    if (!reloadButton || event.target !== reloadButton) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "click") win.location.reload();
  };
  for (const type of PRESS_EVENTS) win.addEventListener(type, onPress, true);

  // A large React 19 page: say once what the lookup costs.
  if ((win as unknown as { setInterval?: unknown }).setInterval) {
    largeTimer = setInterval(() => {
      if (disposed || largeWarned || answer?.source !== "runtime" || (answer.react ?? 0) < 19) return;
      // Only where React is made to record a stack per element (Vite); on Next the lookup reads no stacks (#1530).
      const capture = (win as unknown as { __INSPA_R19__?: { via?: unknown } }).__INSPA_R19__;
      if (capture && capture.via !== "vite") return;
      const elements = doc.getElementsByTagName("*").length;
      if (elements < LARGE_PAGE_ELEMENTS) return;
      largeWarned = true;
      (win as unknown as { console?: Console }).console?.warn(`[inspa] ${largePageWarning(elements)}`);
    }, LARGE_PAGE_CHECK_MS);
  }

  function renderStale(): void {
    const marked = staleKind === "server" ? `[${NO_SOURCE_ATTRIBUTE}]` : `[${STALE_ATTRIBUTE}]`;
    const show = staleKind !== null && ctx.mode !== "off" && !ctx.presenting && !!doc.querySelector(marked);
    if (!show) {
      if (!doc.querySelector(marked)) staleKind = null;
      if (staleNotice) staleNotice.style.display = "none";
      return;
    }
    if (!staleNotice) {
      staleNotice = ctx.makeLabel();
      staleNotice.setAttribute(OVERLAY_ATTRIBUTE, "stale");
      staleNotice.setAttribute("role", "status");
      staleNotice.style.position = "fixed";
      staleNotice.style.left = "12px";
      staleNotice.style.bottom = "12px";
      staleNotice.style.whiteSpace = "normal";
      staleNotice.style.maxWidth = "min(520px, calc(100vw - 24px))";
      staleNotice.style.padding = "6px 10px";
      staleNotice.style.pointerEvents = "auto";
      staleText = doc.createElement("span");
      const reload = doc.createElement("button");
      reload.type = "button";
      reload.setAttribute(OVERLAY_ATTRIBUTE, "stale-reload");
      reload.textContent = STALE_RELOAD_LABEL;
      reload.style.cssText = `display:block;margin:6px 0 2px;pointer-events:auto;cursor:pointer;background:#fff;color:${ACCENT};border:1px solid ${ACCENT};font:inherit;padding:1px 8px;border-radius:3px;`;
      reloadButton = reload;
      staleNotice.append(staleText, reload);
      layer.append(staleNotice);
    }
    const text = STALE_NOTICE[staleKind!];
    if (staleText && staleText.textContent !== text) staleText.textContent = text;
    if (reloadButton) reloadButton.style.display = staleKind === "server" ? "none" : "block";
    staleNotice.style.display = "block";
  }

  function renderUnplaced(): void {
    const show = unplaced !== null && ctx.mode !== "off" && !ctx.presenting;
    if (!show) {
      if (unplacedNotice) unplacedNotice.style.display = "none";
      return;
    }
    if (!unplacedNotice) {
      unplacedNotice = ctx.makeLabel();
      unplacedNotice.setAttribute(OVERLAY_ATTRIBUTE, "unplaced");
      unplacedNotice.setAttribute("role", "status");
      unplacedNotice.style.position = "fixed";
      unplacedNotice.style.left = "12px";
      unplacedNotice.style.bottom = "12px";
      unplacedNotice.style.whiteSpace = "normal";
      unplacedNotice.style.maxWidth = "min(520px, calc(100vw - 24px))";
      unplacedNotice.style.padding = "6px 10px";
      layer.append(unplacedNotice);
    }
    if (unplacedNotice.textContent !== unplaced) unplacedNotice.textContent = unplaced;
    unplacedNotice.style.display = "block";
  }

  return {
    pending: () => (stamper?.unstamped().pending ?? 0) > 0,
    ready() {
      readySent = true;
      // `inspa:ready` has no room for the reason: a `none` known this early is followed by its `inspa:source`.
      if (answer?.detail) void Promise.resolve().then(announce);
      else told = keyOf(answer);
      return answer ? { source: answer.source, ...(answer.react === undefined ? {} : { react: answer.react }) } : {};
    },
    /** The notice: only for `none`, only while a select mode is on (the designer is trying to pick something). */
    render() {
      renderStale();
      renderUnplaced();
      const show = answer?.source === "none" && !!answer.detail && ctx.mode !== "off" && !ctx.presenting;
      if (!show) {
        if (notice) notice.style.display = "none";
        return;
      }
      if (!notice) {
        notice = ctx.makeLabel();
        notice.style.position = "fixed";
        notice.style.left = "12px";
        notice.style.bottom = "12px";
        notice.style.whiteSpace = "normal";
        notice.style.maxWidth = "min(520px, calc(100vw - 24px))";
        notice.style.padding = "6px 10px";
        layer.append(notice);
      }
      if (notice.textContent !== answer!.detail) notice.textContent = answer!.detail!;
      notice.style.display = "block";
    },
    dispose() {
      disposed = true;
      stop();
      stamper?.dispose();
      usageStamper?.dispose();
      unplacedNotice?.remove();
      notice?.remove();
      staleNotice?.remove();
      doc.removeEventListener("mouseover", onPoint, true);
      for (const type of PRESS_EVENTS) win.removeEventListener(type, onPress, true);
      if (largeTimer !== undefined) clearInterval(largeTimer);
    },
  };
}
