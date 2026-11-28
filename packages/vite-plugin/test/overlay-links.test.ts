// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { collectPageLinks } from "../src/overlay/links.js";
import { parsePageLinks, PROTOCOL_VERSION, type LinksMessage, type OverlayToUiMessage } from "../src/overlay/protocol.js";

const PAGE = `
  <header><a href="/">Ledgerly</a></header>
  <nav>
    <a href="/invoices">Invoices</a>
    <a href="/customers/">Customers</a>
    <a href="/settings">Settings</a>
  </nav>
  <main>
    <header><a href="/invoices?status=paid#top">Paid invoices</a></header>
    <a href="/invoices/1042">INV-1042</a>
    <a href="42/edit">Edit (relative)</a>
    <a href="/customers">All customers</a>
    <a href="https://example.com/docs">Docs (another site)</a>
    <a href="mailto:hi@example.com">Mail</a>
    <a href="/export.csv" download>Export</a>
    <a>No href</a>
    <div data-inspa-overlay="layer"><a href="/overlay-only">overlay</a></div>
  </main>
  <footer><a href="/terms">Terms</a></footer>`;

describe("collectPageLinks (#1374)", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/invoices/");
    document.body.innerHTML = PAGE;
  });

  it("lists the same-origin pages the content links to: paths only, each once, in document order", () => {
    // /invoices and /customers are in the nav too, but the content links to them as well.
    expect(collectPageLinks(document).links).toEqual(["/invoices", "/customers", "/invoices/1042", "/invoices/42/edit"]);
  });

  it("keeps the pages only the navigation links to apart (nav, the page's header and footer)", () => {
    expect(collectPageLinks(document).nav).toEqual(["/", "/settings", "/terms"]);
  });

  it("stops at the cap", () => {
    const got = collectPageLinks(document, 3);
    expect([...got.links, ...got.nav].sort()).toEqual(["/", "/customers", "/invoices"]);
  });

  it("parsePageLinks keeps app paths only", () => {
    expect(parsePageLinks(["/a", "/a", "//evil.example", 7, "b", "/c"])).toEqual(["/a", "/c"]);
    expect(parsePageLinks("nope")).toEqual([]);
  });
});

describe("inspa:get-links (#1374)", () => {
  let overlay: OverlayHandle;
  let sent: Array<{ msg: OverlayToUiMessage; to: string | undefined }>;
  const ask = (origin: string) =>
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:get-links", version: PROTOCOL_VERSION }, source: window.parent, origin }));

  beforeEach(() => {
    window.history.replaceState(null, "", "/invoices");
    document.body.innerHTML = PAGE;
    sent = [];
    overlay = installOverlay({ post: (msg, to) => sent.push({ msg, to }), storage: null });
  });
  afterEach(() => overlay.destroy());

  it("answers the asking origin with the page's links", () => {
    ask("http://localhost:4000");
    const answers = sent.filter((s) => s.msg.type === "inspa:links");
    expect(answers).toHaveLength(1);
    expect(answers[0]!.to).toBe("http://localhost:4000");
    const msg = answers[0]!.msg as LinksMessage;
    expect(new URL(msg.url).pathname).toBe("/invoices");
    expect(msg.links).toEqual(["/invoices", "/customers", "/invoices/1042", "/42/edit"]);
    expect(msg.nav).toEqual(["/", "/settings", "/terms"]);
  });

  it("says nothing to a parent without a real origin", () => {
    ask("null");
    expect(sent.some((s) => s.msg.type === "inspa:links")).toBe(false);
  });
});
