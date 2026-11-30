/**
 * Crit deck (master doc › Designer panel actions › P1-6, gate test 8; moved from the classic critDeckModel.ts): selected screens, plus the options asked on
 * them, become a review page a designer can send to anyone, with a comment box per slide, and the comments come back
 * as Markdown that turns into designer notes on the right screens.
 *
 * Pure: no React, no fetch. `buildCritDeck` makes the slides (canvas order), `reviewPageHtml` writes the one
 * self-contained `.html` file (no network: screenshots are data URIs the caller passes in), `critCommentsMarkdown` is
 * what the page's **Copy comments** produces (the page runs the same function), and `parseCritComments` reads that
 * Markdown back into notes per screen.
 *
 * A hosted review link with live comments and approvals (W04) is Inspa Cloud's; nothing here pretends to have one.
 */

/** What the deck reads of a note (a canvas note anchored to the screen: E05 FR-16). */
export interface CritNote {
  route?: string;
  text: string;
  resolved?: boolean;
}

/** One option of a screen's option set, as the canvas draws it (`CanvasOptions.tsx`). */
export interface CritOption {
  letter: string;
  name: string;
  /** `+3 −1 · 1 file`, once it is ready. */
  summary?: string;
  /** Ready options go on the slide; writing and failed ones are left out and counted. */
  state: "ready" | "writing" | "failed";
}

/** The options asked on one screen: the prompt and each option. */
export interface CritOptionSet {
  prompt: string;
  options: readonly CritOption[];
}

export interface CritSlideOption {
  letter: string;
  name: string;
  summary?: string;
}

export interface CritSlide {
  /** Stable key: the screen id, or `<screen id>:options` for its options slide. */
  key: string;
  kind: "screen" | "options";
  screenId: string;
  /** Unique within the deck: the comments come back under it (`## <title>`). */
  title: string;
  route: string;
  dataState?: string;
  /** The designer's notes on the screen ("Notes from the designer"). */
  notes: string[];
  /** Options slide: the prompt the options were asked with. */
  prompt?: string;
  /** Options slide: the Ready options, in letter order. */
  options?: CritSlideOption[];
  /** Options slide: how many were still writing or had failed (left out). */
  leftOut?: number;
}

export interface CritDeck {
  title: string;
  slides: CritSlide[];
}

export interface CritScreen {
  id: string;
  route: string;
  label?: string;
  dataState?: string;
}

/** `/invoices?x=1#top` → `/invoices`: notes are pinned to a page, a screen may carry a query. */
function pagePath(route: string | undefined): string {
  const r = (route ?? "/").split(/[?#]/)[0] ?? "/";
  return r === "" ? "/" : r;
}

/**
 * The deck's slides in canvas order: one per screen, then (for a screen with an option set) one slide for the
 * original plus each Ready option. Writing or failed options are left out and the slide counts them.
 */
export function buildCritDeck({
  screens,
  options = {},
  notes = [],
  title,
}: {
  screens: readonly CritScreen[];
  /** Option sets by screen id. */
  options?: Readonly<Record<string, CritOptionSet | undefined>>;
  notes?: readonly CritNote[];
  title?: string;
}): CritDeck {
  const used = new Map<string, number>();
  const unique = (t: string): string => {
    const n = (used.get(t) ?? 0) + 1;
    used.set(t, n);
    return n === 1 ? t : `${t} (${n})`;
  };
  const slides: CritSlide[] = [];
  for (const s of screens) {
    const name = s.label?.trim() || s.route || "/";
    const screenNotes = notes
      .filter((n) => !n.resolved && pagePath(n.route) === pagePath(s.route))
      .map((n) => n.text.trim())
      .filter(Boolean);
    const base = { screenId: s.id, route: s.route, ...(s.dataState ? { dataState: s.dataState } : {}) };
    slides.push({ key: s.id, kind: "screen", title: unique(name), ...base, notes: screenNotes });
    const set = options[s.id];
    if (set && set.options.length) {
      const ready = set.options.filter((o) => o.state === "ready");
      slides.push({
        key: `${s.id}:options`,
        kind: "options",
        title: unique(`${name} · options`),
        ...base,
        notes: [],
        prompt: set.prompt,
        options: ready.map((o) => ({ letter: o.letter, name: o.name, ...(o.summary ? { summary: o.summary } : {}) })),
        leftOut: set.options.length - ready.length,
      });
    }
  }
  const n = screens.length;
  return { title: title?.trim() || `Crit: ${n} screen${n === 1 ? "" : "s"}`, slides };
}

/** What a reviewer wrote on one slide. */
export interface CritComment {
  title: string;
  text: string;
}

/**
 * The page's **Copy comments**: `# <deck>` then `## <slide title>` and its comment, for each slide with one. The
 * review page embeds this function's source, so it stays self-contained (no imports, no helpers outside it).
 */
export function critCommentsMarkdown(deckTitle: string, comments: ReadonlyArray<{ title: string; text: string }>): string {
  // A line that starts with `#` inside a comment is escaped, so it never reads as a slide heading.
  const esc = (t: string) =>
    t
      .trim()
      .split("\n")
      .map((l) => (/^\s*#/.test(l) ? "\\" + l : l))
      .join("\n");
  const out = ["# " + deckTitle.replace(/\n/g, " ")];
  for (const c of comments) {
    if (!c.text || !c.text.trim()) continue;
    out.push("", "## " + c.title.replace(/\n/g, " "), "", esc(c.text));
  }
  return out.join("\n") + "\n";
}

/** A comment pasted back, matched to its slide's screen. */
export interface CritNoteBack {
  screenId: string;
  route: string;
  slideTitle: string;
  text: string;
}

/**
 * **Paste comments back**: the Markdown from Copy comments → one note per commented slide, on that slide's screen.
 * Headings that match no slide (an edited title, another deck) come back in `unmatched`.
 */
export function parseCritComments(markdown: string, deck: CritDeck): { notes: CritNoteBack[]; unmatched: string[] } {
  const byTitle = new Map(deck.slides.map((s) => [s.title, s]));
  const notes: CritNoteBack[] = [];
  const unmatched: string[] = [];
  let title: string | null = null;
  let body: string[] = [];
  const flush = () => {
    if (title === null) return;
    const text = body.join("\n").trim();
    if (text) {
      const slide = byTitle.get(title);
      if (slide) notes.push({ screenId: slide.screenId, route: slide.route, slideTitle: slide.title, text });
      else unmatched.push(title);
    }
    title = null;
    body = [];
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const h2 = /^##\s+(.*?)\s*$/.exec(line);
    if (h2) {
      flush();
      title = h2[1] ?? "";
      continue;
    }
    if (/^#\s/.test(line)) {
      flush();
      continue;
    }
    if (title !== null) body.push(line.replace(/^(\s*)\\#/, "$1#"));
  }
  flush();
  return { notes, unmatched };
}

/** A slide's screenshot: a `data:` URI, or null when it could not be had. Options use `<screen id>:<letter>`. */
export type CritShots = Readonly<Record<string, string | null | undefined>>;

/** The key of an option's screenshot in `CritShots`. */
export const optionShotKey = (screenId: string, letter: string) => `${screenId}:${letter}`;

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function shot(src: string | null | undefined, missing: string, alt: string): string {
  // Only inline images: the page never reaches the network.
  if (src && src.startsWith("data:image/")) return `<img src="${esc(src)}" alt="${esc(alt)}">`;
  return `<div class="missing">${esc(missing)}</div>`;
}

/**
 * The review page: one self-contained `.html` file (inline styles and script, images as data URIs, no network).
 * Each slide has a comment box; the comments stay while the page is open and **Copy comments** copies them as
 * Markdown. `asks` is the designer's optional "What I want feedback on" per slide key.
 */
export function reviewPageHtml(deck: CritDeck, shots: CritShots = {}, asks: Readonly<Record<string, string | undefined>> = {}): string {
  const sections = deck.slides.map((s, i) => {
    const meta = [s.route, s.dataState ? `data: ${s.dataState}` : ""].filter(Boolean).map(esc).join(" · ");
    const ask = asks[s.key]?.trim();
    const parts: string[] = [];
    parts.push(`<header><span class="n">${i + 1}</span><h2>${esc(s.title)}</h2><span class="meta">${meta}</span></header>`);
    if (ask) parts.push(`<p class="ask"><b>What I want feedback on:</b> ${esc(ask)}</p>`);
    if (s.kind === "screen") {
      parts.push(`<figure>${shot(shots[s.key], `No screenshot of ${s.title} yet`, s.title)}</figure>`);
    } else {
      const tiles = [`<figure><figcaption>Original</figcaption>${shot(shots[s.screenId], "No screenshot of the original yet", "Original")}</figure>`];
      for (const o of s.options ?? []) {
        tiles.push(
          `<figure><figcaption><b>${esc(o.letter)}</b> ${esc(o.name)}${o.summary ? ` <span class="sum">${esc(o.summary)}</span>` : ""}</figcaption>` +
            `${shot(shots[optionShotKey(s.screenId, o.letter)], `No screenshot of option ${o.letter} yet`, `Option ${o.letter}`)}</figure>`,
        );
      }
      if (s.prompt) parts.push(`<p class="prompt"><b>Asked:</b> ${esc(s.prompt)}</p>`);
      parts.push(`<div class="tiles">${tiles.join("")}</div>`);
      if (s.leftOut)
        parts.push(`<p class="left">${s.leftOut} option${s.leftOut === 1 ? " was" : "s were"} not ready and ${s.leftOut === 1 ? "is" : "are"} left out.</p>`);
    }
    if (s.notes.length) parts.push(`<div class="notes"><b>Notes from the designer</b><ul>${s.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>`);
    parts.push(`<label class="c">Your comment<textarea data-crit-comment rows="3" placeholder="What works, what doesn't"></textarea></label>`);
    return `<section class="slide" data-title="${esc(s.title)}">${parts.join("")}</section>`;
  });
  const script = `(function(){
var toMarkdown = ${critCommentsMarkdown.toString()};
var deckTitle = ${JSON.stringify(deck.title).replace(/</g, "\\u003c")};
function collect(){return Array.prototype.map.call(document.querySelectorAll("section.slide"),function(s){var t=s.querySelector("textarea");return {title:s.getAttribute("data-title")||"",text:t?t.value:""};});}
var out=document.getElementById("crit-out"),btn=document.getElementById("crit-copy"),st=document.getElementById("crit-status");
btn.addEventListener("click",function(){var md=toMarkdown(deckTitle,collect());out.value=md;out.hidden=false;
var done=function(){st.textContent="Copied. Paste it back to the designer.";};var fail=function(){out.select();st.textContent="Select the text below and copy it.";};
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(md).then(done,fail);}else{fail();}});
window.addEventListener("beforeunload",function(e){if(collect().some(function(c){return c.text.trim();})&&out.hidden){e.preventDefault();e.returnValue="";}});
})();`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${esc(deck.title)}</title>
<style>
/* A standalone file: it cannot load the editor's tokens, so it uses the browser's system colours (light and dark). */
:root{color-scheme:light dark;--ink:CanvasText;--ink-2:GrayText;--line:color-mix(in srgb,CanvasText 14%,Canvas);--paper:Canvas;--canvas:color-mix(in srgb,CanvasText 4%,Canvas);--accent:AccentColor;--on-accent:AccentColorText}
*{box-sizing:border-box}
body{margin:0;background:var(--canvas);color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:32px 16px 96px;display:flex;flex-direction:column;gap:24px}
h1{font-size:24px;margin:0}
.lede{color:var(--ink-2);margin:4px 0 0}
.slide{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:12px}
.slide header{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.slide h2{font-size:17px;margin:0}
.n{font-variant-numeric:tabular-nums;color:var(--ink-2)}
.meta,.sum,.left,figcaption{color:var(--ink-2);font-size:12.5px}
figure{margin:0;display:flex;flex-direction:column;gap:6px;min-width:0}
img{max-width:100%;height:auto;border:1px solid var(--line);border-radius:8px;display:block}
.missing{border:1px dashed var(--line);border-radius:8px;padding:32px 16px;text-align:center;color:var(--ink-2)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.notes ul{margin:4px 0 0;padding-left:20px}
.c{display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:12.5px}
textarea{font:inherit;font-weight:400;color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:8px;padding:8px 10px;resize:vertical}
textarea:focus{outline:2px solid var(--accent);outline-offset:1px}
.bar{position:sticky;bottom:0;display:flex;align-items:center;gap:12px;padding:12px 0;background:var(--canvas)}
button{font:inherit;font-weight:600;color:var(--on-accent);background:var(--accent);border:0;border-radius:8px;padding:8px 14px;cursor:pointer}
#crit-out{width:100%;min-height:140px;font-family:ui-monospace,monospace;font-size:12.5px}
</style>
</head>
<body>
<main>
<div><h1>${esc(deck.title)}</h1><p class="lede">${deck.slides.length} slide${deck.slides.length === 1 ? "" : "s"}. Leave a comment on any slide, then Copy comments and send them back.</p></div>
${sections.join("\n")}
<div class="bar"><button type="button" id="crit-copy">Copy comments</button><span id="crit-status" role="status"></span></div>
<textarea id="crit-out" hidden readonly aria-label="Your comments as Markdown"></textarea>
</main>
<script>${script}</script>
</body>
</html>
`;
}
