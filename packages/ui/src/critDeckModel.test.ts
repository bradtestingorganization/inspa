/** Crit deck (P1-6): slides from screens and options, the review page, and the comments' Markdown round trip. */
import { afterEach, describe, expect, it } from "vitest";
import { buildCritDeck, critCommentsMarkdown, optionShotKey, parseCritComments, reviewPageHtml, type CritOptionSet } from "./critDeckModel.js";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

const screens = [
  { id: "a", route: "/invoices", label: "Invoices" },
  { id: "b", route: "/invoices/42?tab=items", label: "Invoice", dataState: "overdue" },
  { id: "c", route: "/customers" },
];
const options: Record<string, CritOptionSet> = {
  a: {
    prompt: "make overdue impossible to miss",
    options: [
      { letter: "A", name: "Warm", summary: "+3 −1 · 1 file", state: "ready" },
      { letter: "B", name: "Bold", summary: "+8 −2 · 2 files", state: "ready" },
      { letter: "C", name: "Calm", state: "writing" },
    ],
  },
};
const notes = [
  { route: "/invoices", text: "kept 16px to align with the table" },
  { route: "/invoices/42", text: "the total stays right-aligned" },
  { route: "/invoices", text: "old one", resolved: true },
  { route: "/settings", text: "not on any slide" },
];

describe("buildCritDeck", () => {
  it("makes one slide per screen in canvas order, with the options slide after its screen", () => {
    const deck = buildCritDeck({ screens, options, notes, title: "Overdue polish" });
    expect(deck.title).toBe("Overdue polish");
    expect(deck.slides.map((s) => [s.kind, s.title])).toEqual([
      ["screen", "Invoices"],
      ["options", "Invoices · options"],
      ["screen", "Invoice"],
      ["screen", "/customers"],
    ]);
    expect(deck.slides[2]).toMatchObject({ screenId: "b", route: "/invoices/42?tab=items", dataState: "overdue" });
  });

  it("puts each screen's open notes on its slide (matched by page, query ignored)", () => {
    const deck = buildCritDeck({ screens, notes });
    expect(deck.slides.map((s) => s.notes)).toEqual([["kept 16px to align with the table"], ["the total stays right-aligned"], []]);
  });

  it("shows the Ready options with the prompt and counts the ones left out", () => {
    const opt = buildCritDeck({ screens, options }).slides[1]!;
    expect(opt.prompt).toBe("make overdue impossible to miss");
    expect(opt.options).toEqual([
      { letter: "A", name: "Warm", summary: "+3 −1 · 1 file" },
      { letter: "B", name: "Bold", summary: "+8 −2 · 2 files" },
    ]);
    expect(opt.leftOut).toBe(1);
  });

  it("keeps slide titles unique and names an untitled deck after its screens", () => {
    const deck = buildCritDeck({ screens: [{ id: "x", route: "/" }, { id: "y", route: "/" }] });
    expect(deck.slides.map((s) => s.title)).toEqual(["/", "/ (2)"]);
    expect(deck.title).toBe("Crit: 2 screens");
  });
});

describe("reviewPageHtml", () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  afterEach(() => {
    document.body.innerHTML = "";
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  });

  const deck = buildCritDeck({ screens, options, notes, title: "Overdue <polish>" });

  it("is one offline file: every slide title, inlined images, no network references", () => {
    const html = reviewPageHtml(deck, { a: PNG, [optionShotKey("a", "A")]: PNG, c: PNG });
    for (const s of deck.slides) expect(html).toContain(s.title);
    expect(html).toContain(`<img src="${PNG}"`);
    expect(html).toContain("Overdue &lt;polish&gt;");
    expect(html).not.toMatch(/(src|href)="https?:/);
    expect(html).toContain("default-src 'none'");
  });

  it("says when a shot can't be had instead of leaving a blank", () => {
    const html = reviewPageHtml(deck, { a: PNG, [optionShotKey("a", "A")]: PNG, b: null, c: "https://example.test/x.png" });
    expect(html).toContain("No screenshot of Invoice yet");
    expect(html).toContain("No screenshot of option B yet");
    expect(html).toContain("No screenshot of /customers yet");
    expect(html).toContain("1 option was not ready and is left out.");
  });

  it("shows the designer's notes and feedback asks", () => {
    const html = reviewPageHtml(deck, {}, { a: "Is the red too loud?" });
    expect(html).toContain("Notes from the designer");
    expect(html).toContain("kept 16px to align with the table");
    expect(html).toContain("What I want feedback on:</b> Is the red too loud?");
  });

  it("Copy comments on the page gives the Markdown that pastes back as notes on the right screens", async () => {
    const html = reviewPageHtml(deck);
    const doc = new DOMParser().parseFromString(html, "text/html");
    // Fill the existing <body>, never replace it: the ui project shares one jsdom window per worker
    // (isolate: false), and Testing Library's `screen` stays bound to the <body> it saw first, so a new
    // <body> left every later file in the worker querying an empty, detached one (#317).
    document.body.innerHTML = doc.body.innerHTML;
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (t: string) => ((copied = t), Promise.resolve()) } });
    // Run the page's own script, as a browser would.
    new Function(doc.querySelector("script")!.textContent!)();
    const boxes = document.querySelectorAll<HTMLTextAreaElement>("textarea[data-crit-comment]");
    expect(boxes).toHaveLength(deck.slides.length);
    boxes[0]!.value = "Red reads as an error.\n# not a heading";
    boxes[2]!.value = "Love the total.";
    document.getElementById("crit-copy")!.click();
    await Promise.resolve();
    expect(copied).toBe(critCommentsMarkdown(deck.title, [
      { title: "Invoices", text: "Red reads as an error.\n# not a heading" },
      { title: "Invoice", text: "Love the total." },
    ]));
    const back = parseCritComments(copied, deck);
    expect(back.unmatched).toEqual([]);
    expect(back.notes).toEqual([
      { screenId: "a", route: "/invoices", slideTitle: "Invoices", text: "Red reads as an error.\n# not a heading" },
      { screenId: "b", route: "/invoices/42?tab=items", slideTitle: "Invoice", text: "Love the total." },
    ]);
  });
});

describe("parseCritComments", () => {
  const deck = buildCritDeck({ screens, options });

  it("reads `## <slide title>` sections, skips empty ones and reports headings no slide has", () => {
    const md = "# Crit\n\n## Invoices · options\n\nB, but calmer.\r\n\n## Invoice\n\n## Gone screen\n\nhello\n";
    expect(parseCritComments(md, deck)).toEqual({
      notes: [{ screenId: "a", route: "/invoices", slideTitle: "Invoices · options", text: "B, but calmer." }],
      unmatched: ["Gone screen"],
    });
  });

  it("round-trips multi-line comments", () => {
    const md = critCommentsMarkdown("Crit", [{ title: "/customers", text: "one\n\n## two\nthree" }]);
    expect(parseCritComments(md, deck).notes.map((n) => n.text)).toEqual(["one\n\n## two\nthree"]);
  });
});
