// The hidden frame that scans the app's pages for links (master doc › E03 Canvas SH-6) is not the canvas: its pages'
// overlays say `inspa:ready` and, finding the canvas frame's saved selection on another path, `inspa:selection-lost`.
// Heard as the canvas's, they dropped the tokens of what the designer selected, and the next direct edit of an app
// without the build plugin went with none and landed in no file (#1615, the cause of #1524).
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSelection, tokenFor, withSelection } from "../api/source-rev.js";
import { SCAN_PAGE_TIMEOUT_MS, scanLinks } from "./hostPages.js";

const SRC = "src/components/Hero.tsx:23:34";
const TOKEN = `${SRC}#${"9b67".repeat(4)}.${"a".repeat(16)}`;
const select = { type: "inspa:select", version: 1, src: SRC, tag: "h1", tokens: { [SRC]: TOKEN } };

/** A message from `source`, as the window hears a frame's postMessage. */
const post = (data: unknown, source: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: source as Window }));

afterEach(() => {
  vi.useRealTimers();
  resetSelection();
  document.body.innerHTML = "";
});

describe("page-scan frames and the canvas selection's tokens (#1615)", () => {
  it("a scanned page's ready and selection-lost keep the canvas selection's tokens, and the edit goes with them", async () => {
    vi.useFakeTimers();
    // The canvas frame on the page, which selected an element.
    const canvas = document.createElement("iframe");
    document.body.appendChild(canvas);
    post(select, canvas.contentWindow);
    expect(tokenFor(SRC)).toBe(TOKEN);

    const scanned = scanLinks("http://127.0.0.1:5173/", ["/docs/useform/reset", "/advanced-usage"], () => false);
    const scan = [...document.querySelectorAll("iframe")].find((f) => f !== canvas)!;
    expect(scan.getAttribute("aria-hidden")).toBe("true");
    // Each page it loads: the overlay is ready, and finds a saved selection of another path.
    post({ type: "inspa:ready", version: 1 }, scan.contentWindow);
    post({ type: "inspa:selection-lost", version: 1 }, scan.contentWindow);
    expect(tokenFor(SRC)).toBe(TOKEN);

    // The commit: the request carries the selection's tokens.
    const sent: Headers[] = [];
    const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
      sent.push(new Headers(init?.headers));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await withSelection(fetchImpl)("/api/text-edit", { method: "POST", body: JSON.stringify({ src: SRC, text: "New" }) });
    expect(JSON.parse(decodeURIComponent(sent[0]!.get("X-Inspa-Selection-Tokens") ?? "{}"))).toEqual({ [SRC]: TOKEN });

    // The scan ends (its pages never answer here) and its frame goes; the canvas frame's own reload still clears.
    await vi.advanceTimersByTimeAsync(SCAN_PAGE_TIMEOUT_MS * 2 + 10);
    await scanned;
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    post({ type: "inspa:ready", version: 1 }, canvas.contentWindow);
    expect(tokenFor(SRC)).toBeUndefined();
  });
});
