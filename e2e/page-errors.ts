// Fixture apps load with no page errors (AU-16c, #1674): open a fixture app in the editor, visit every screen, every
// state in each screen's state menu (fixtures, held request states and pinned states) and every Library card's
// preview, and collect each frame's `pageerror` and console errors on the way. Used by e2e/fixture-page-errors.spec.ts
// (Ledgerly, PR tier) and e2e/fixture-page-errors-routers.spec.ts (the router fixtures, main-e2e).
//
// Why the Library too: the error that started this (audit #1647, #1667) was not in a frame state but in the Library's
// single render of InvoiceTable (`/__inspa/component?...&single=1`), which only runs once the Library is open.
import { expect, type ConsoleMessage, type Frame, type Locator, type Page } from "@playwright/test";

/**
 * Errors we ignore, each named with the open ticket that will fix it. An entry goes when its ticket closes: the
 * ticket (#1674) says to allow the known 404s only while their tickets are open, and #1014 (`/api/workspaces`) and
 * #1296 (`/api/home/recents`) are both closed, so nothing is allowed today.
 */
export const KNOWN_ERRORS: ReadonlyArray<KnownError> = [];

/** An error a fixture is allowed while `ticket` is open: `match` is tested on the error's text and on its URL. */
export interface KnownError {
  ticket: number;
  match: RegExp;
}

export interface PageErrorHit {
  /** Where the sweep was: "<frame> › <state>", "canvas load" or "Library › <card>". */
  step: string;
  kind: "pageerror" | "console";
  /** The page the error came from (the script or resource URL for a console error, when the browser gives one). */
  url: string;
  /** The error's first line. */
  first: string;
}

/** A screen of the workspace the sweep seeds: one per route, two per row so every frame stays live at fit zoom. */
export function sweepWorkspace(routes: readonly string[]) {
  return {
    schemaVersion: 2,
    screens: routes.map((route, i) => ({
      id: `s${i + 1}`,
      route,
      label: route === "/" ? "Home" : route,
      viewport: "desktop",
      x: (i % 2) * 1440,
      y: Math.floor(i / 2) * 960,
      w: 1280,
      h: 800,
    })),
  };
}

/** The app's routes that can be opened as they are (no `:id`, `$id` or `[id]` segment), from `GET /api/routes`. */
export async function staticRoutes(page: Page, baseUrl: string): Promise<string[]> {
  const res = await page.request.get(new URL("/api/routes", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { routes: Array<{ path: string }> };
  const paths = body.routes.map((r) => r.path).filter((p) => p && !/[:$[*]/.test(p));
  // An app with no router (and no nav links) has one screen: its root.
  return paths.length ? [...new Set(paths)] : ["/"];
}

/**
 * Collects `pageerror` and console errors from the editor page and every frame in it, each tagged with the sweep's
 * current step. Console errors from the editor's own origin are not the app's and are left out (the editor has its
 * own specs); a page error anywhere counts.
 */
export class PageErrors {
  readonly hits: PageErrorHit[] = [];
  step = "canvas load";
  private readonly editorOrigin: string;

  /** `known`: this fixture's own known errors, each named with its open ticket, on top of KNOWN_ERRORS. */
  constructor(
    page: Page,
    baseUrl: string,
    private readonly known: readonly KnownError[] = [],
  ) {
    this.editorOrigin = new URL(baseUrl).origin;
    this.watch(page);
  }

  /** Collect `page`'s errors too (a second page the sweep opens). */
  watch(page: Page): void {
    page.on("pageerror", (err) => this.add("pageerror", firstUrl(err.stack ?? ""), `${err.name}: ${err.message}`));
    page.on("console", (msg) => this.console(msg));
  }

  private readonly pending: Promise<void>[] = [];

  private console(msg: ConsoleMessage) {
    if (msg.type() !== "error") return;
    const url = msg.location().url ?? "";
    if (url && safeOrigin(url) === this.editorOrigin) return;
    const step = this.step;
    this.pending.push(
      textOf(msg).then((text) => {
        const at = this.step;
        this.step = step;
        this.add("console", url, text);
        this.step = at;
      }),
    );
  }

  /** Wait for the console errors still being read (their arguments are read from the page). */
  async flush(): Promise<void> {
    await Promise.all(this.pending.splice(0));
  }

  private add(kind: PageErrorHit["kind"], url: string, text: string) {
    const first = (text.split("\n")[0] ?? "").trim();
    if ([...KNOWN_ERRORS, ...this.known].some((k) => k.match.test(text) || k.match.test(url))) return;
    this.hits.push({ step: this.step, kind, url, first });
  }

  /** "Invoices › Empty: TypeError: ... (console, http://...)" lines, one per error, for the failure message. */
  report(): string {
    return this.hits.map((h) => `${h.step}: ${h.first} (${h.kind}${h.url ? `, ${h.url}` : ""})`).join("\n");
  }
}

/** A console message's text with `%o`-style arguments read from the page (an Error's message, not "%o"). */
async function textOf(msg: ConsoleMessage): Promise<string> {
  const text = msg.text();
  if (!/%[osdifcO]/.test(text)) return text;
  const args = await Promise.all(
    msg.args().map((a) => a.evaluate((v) => (v instanceof Error ? `${v.name}: ${v.message}` : typeof v === "string" ? v : JSON.stringify(v))).catch(() => "")),
  );
  // The first argument is the format string itself ("%o\n\n%s\n\n%s\n", React's caught-error log).
  return args.slice(1).filter(Boolean).join(" ") || text;
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function firstUrl(stack: string): string {
  return /https?:\/\/[^\s)]+/.exec(stack)?.[0] ?? "";
}

const frameOf = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const appIframe = (page: Page, id: string) => frameOf(page, id).locator("iframe.ed-app");
const chipOf = (page: Page, id: string) => frameOf(page, id).getByTestId("editor-frame-state");

/** The Playwright frame inside screen `id`'s iframe. */
async function contentOf(iframe: Locator): Promise<Frame> {
  const handle = await iframe.elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error("the frame has no document");
  return frame;
}

/**
 * Wait until `iframe`'s document is the page its src names (`want`, when given, must also hold for the src), finished
 * loading and painted twice: React renders (and throws) before then. `sameUrl` false skips the URL check, for a page
 * that changes its own URL. Returns the src it settled on.
 */
async function settled(iframe: Locator, want?: (src: string) => boolean, sameUrl = true): Promise<string> {
  let seen = "";
  await expect
    .poll(
      async () => {
        const src = (await iframe.getAttribute("src")) ?? "";
        seen = src;
        if (!src || (want && !want(src))) return `src ${src}`;
        const frame = await contentOf(iframe).catch(() => null);
        if (!frame) return "no document";
        if (sameUrl && stripHash(frame.url()) !== stripHash(new URL(src, iframe.page().url()).toString())) return `on ${frame.url()}`;
        return frame
          .evaluate(() =>
            document.readyState !== "complete"
              ? document.readyState
              : new Promise<string>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done("ready")))),
          )
          .catch((e: Error) => e.message.split("\n")[0] ?? "");
      },
      { timeout: 60_000 },
    )
    .toBe("ready");
  return seen;
}

const stripHash = (u: string) => u.replace(/#.*$/, "");

/**
 * Open the editor at `baseUrl` with the workspace's screens and wait until every frame is live and has said which
 * states it has (inspa:ready). Returns the screens' ids.
 */
export async function openCanvas(page: Page, baseUrl: string, count: number): Promise<string[]> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
      localStorage.removeItem("inspa:last-selection");
    } catch {
      // Storage blocked: the welcome toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(count, { timeout: 60_000 });
  const ids = Array.from({ length: count }, (_, i) => `s${i + 1}`);
  for (const id of ids) {
    await expect(appIframe(page, id)).toHaveAttribute("data-loaded", "", { timeout: 90_000 });
    await settled(appIframe(page, id));
  }
  return ids;
}

/** Screen `id`'s state rows, in menu order: `[{ id, text }]` (the first is the live data, id ""). */
async function stateRows(page: Page, id: string): Promise<Array<{ id: string; text: string }>> {
  await openStateMenu(page, id);
  const menu = page.getByTestId("editor-frame-state-menu");
  const rows = await menu.locator('[role="menuitemradio"]').evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute("data-item") ?? "",
      text: el.querySelector("span:not(.v-tn):not(.r)")?.textContent?.trim() ?? el.textContent?.trim() ?? "",
    })),
  );
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  return rows;
}

async function openStateMenu(page: Page, id: string): Promise<void> {
  const menu = page.getByTestId("editor-frame-state-menu");
  await expect(async () => {
    // A frame's header chips show on hover (V3-02 T-CV-07).
    await frameOf(page, id)
      .getByTestId("editor-frame-header")
      .hover({ position: { x: 4, y: 12 }, timeout: 5_000 });
    await chipOf(page, id).click({ timeout: 5_000 });
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/**
 * Visit every state of every screen: wait until the frame shows it, then move on. Each error is tagged
 * "<screen> › <state>". Ends with every screen back on its live data.
 */
export async function visitStates(page: Page, errors: PageErrors, ids: readonly string[], labels: readonly string[]): Promise<number> {
  // The chips say which states each frame has once its app said inspa:ready: no count before that.
  for (const id of ids) await expect(chipOf(page, id).locator(".c")).toHaveText(/of \d+/, { timeout: 30_000 });
  let visited = 0;
  for (const [i, id] of ids.entries()) {
    const rows = await stateRows(page, id);
    // Every other state first, then back to the first (the live data).
    for (const row of [...rows.slice(1), ...rows.slice(0, 1)]) {
      errors.step = `${labels[i]} › ${row.text || row.id || "Data"}`;
      const before = (await appIframe(page, id).getAttribute("src")) ?? "";
      await openStateMenu(page, id);
      await page.getByTestId("editor-frame-state-menu").locator(`[data-item="${row.id}"]`).click();
      await expect(page.getByTestId("editor-frame-state-menu")).toHaveCount(0);
      await expect(chipOf(page, id)).toHaveAttribute("data-state", row.id);
      // The frame reloads on the state's URL (a fixture's ?state=<id>); a pinned state replays in the page it is on.
      await settled(appIframe(page, id), (src) => row.id.startsWith("pin-") || src !== before);
      visited++;
    }
  }
  errors.step = "after the states";
  return visited;
}

/**
 * Open the Library (⌘4) and bring every card's preview into view until it has loaded: each card renders its
 * component alone through the app's harness (`/__inspa/component?...&single=1`). Returns how many previews loaded.
 */
export async function visitLibrary(page: Page, errors: PageErrors): Promise<number> {
  errors.step = "Library";
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+4");
  const previews = page.locator("iframe.ed-lib-pv");
  // A project with no components of its own shows no previews; the panel itself still opened.
  await expect(page.getByTestId("library-components").or(page.getByTestId("library-empty"))).toBeVisible({ timeout: 30_000 });
  const count = await previews.count();
  for (let i = 0; i < count; i++) {
    const pv = previews.nth(i);
    const src = (await pv.getAttribute("src")) ?? "";
    errors.step = `Library › ${new URL(src).searchParams.get("name") ?? `card ${i + 1}`}`;
    await pv.scrollIntoViewIfNeeded();
    // The harness page moves itself onto a route of the app (history), so its URL is not the src's.
    await settled(pv, (u) => u.includes("/__inspa/component"), false);
  }
  errors.step = "after the Library";
  return count;
}

/**
 * Render every component in the project's catalog (`GET /api/components`) alone, the way the Library's single render
 * and a component frame on the canvas do: `/__inspa/component?name=...&file=...&single=1` on the app's dev server,
 * with no props. A component that needs data must say so in its cell ("needs props"), not log an error: that render is
 * where #1667's InvoiceTable error was. Skipped (returns 0) for a project with no harness (Next). `appUrl` is any
 * frame's src. Returns how many components rendered.
 */
export async function visitComponents(page: Page, errors: PageErrors, baseUrl: string, appUrl: string): Promise<number> {
  const res = await page.request.get(new URL("/api/components", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { components: Array<{ name: string; file: string }>; harness?: boolean };
  if (body.harness === false) return 0;
  const solo = await page.context().newPage();
  errors.watch(solo);
  try {
    for (const c of body.components) {
      errors.step = `Component › ${c.name} (${c.file})`;
      const u = new URL("/__inspa/component", new URL(appUrl, baseUrl).origin);
      u.searchParams.set("name", c.name);
      u.searchParams.set("file", c.file);
      u.searchParams.set("single", "1");
      await solo.goto(u.toString(), { waitUntil: "load" });
      // React renders (and its root logs what a boundary caught) before the second paint.
      await solo.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      // Read the errors' arguments while their page is still open.
      await errors.flush();
    }
  } finally {
    await solo.close();
  }
  errors.step = "after the components";
  return body.components.length;
}
