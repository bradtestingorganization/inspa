/**
 * Saved review threads (#941): find each thread's element again on the page.
 *
 * Inspa Cloud sends the anchors of a review's saved threads with
 * `inspa:anchors`; the overlay re-attaches a numbered pin to each element it
 * finds and answers which threads it found and which it did not
 * (`inspa:anchors-result`), so the viewer can list the rest as "element not
 * found" instead of dropping them.
 *
 * The matching rules are the #178 anchor rules of Inspa Cloud
 * (`cloud/src/comments/anchor.ts`, `resolveAnchor`), copied here because
 * the overlay has no runtime dependencies; a parity test runs both on the
 * same cases (`cloud/test/anchor-parity.test.ts`):
 *   1. exact `src` (file:line:col) — confidence 1;
 *   2. same file + same component: same text first, then the nearest line;
 *   3. same text snippet.
 * Ties go to the same text, then the same CSS path, then page order.
 *
 * Matching runs inside the preview, so the page's text never leaves the frame
 * for this: only thread ids, how each matched and how confidently do.
 */

/** What Cloud stores for a thread's element (`Anchor` in cloud). */
export interface ThreadAnchorInput {
  src?: string | null;
  component?: string | null;
  cssPath?: string | null;
  text?: string | null;
}

/** One element of the page as the matcher sees it. */
export interface AnchorCandidate {
  src?: string | null;
  component?: string | null;
  cssPath?: string | null;
  text?: string | null;
}

export type AnchorMatchKind = "src" | "component" | "text";

export interface AnchorMatch<T> {
  match: T;
  /** 0..1. 1 = same source location; lower = a fuzzier re-attachment. */
  confidence: number;
  by: AnchorMatchKind;
}

/** Same limit as Cloud's `ANCHOR_TEXT_MAX` and the overlay's `PIN_TEXT_MAX`. */
const TEXT_MAX = 120;

function parseLoc(src: string | null | undefined): { file: string; line: number } | null {
  if (!src) return null;
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(src.trim());
  return m ? { file: m[1]!, line: Number(m[2]) } : null;
}

function normalizeText(text: string | null | undefined): string | null {
  if (text == null) return null;
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > TEXT_MAX ? t.slice(0, TEXT_MAX) : t;
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeText(a);
  const y = normalizeText(b);
  return x !== null && y !== null && x.toLowerCase() === y.toLowerCase();
}

function best<T>(items: T[], score: (t: T) => number): T | undefined {
  let top: T | undefined;
  let topScore = -Infinity;
  for (const it of items) {
    const s = score(it);
    if (s > topScore) {
      top = it;
      topScore = s;
    }
  }
  return top;
}

const round = (n: number) => Math.round(Math.min(1, n) * 100) / 100;
const clean = (s: string | null | undefined) => (typeof s === "string" && s.trim() ? s.trim() : null);

/** Find `anchor`'s element among `candidates` (#178 rules, see above); null when nothing matches. */
export function resolveThreadAnchor<T extends AnchorCandidate>(input: ThreadAnchorInput, candidates: readonly T[]): AnchorMatch<T> | null {
  const anchor = { src: clean(input.src), component: clean(input.component), cssPath: clean(input.cssPath), text: normalizeText(input.text) };
  const list = [...candidates];
  const tie = (c: T) => (sameText(anchor.text, c.text) ? 2 : 0) + (anchor.cssPath && c.cssPath === anchor.cssPath ? 1 : 0);

  if (anchor.src) {
    const m = best(
      list.filter((c) => c.src?.trim() === anchor.src),
      tie,
    );
    if (m) return { match: m, confidence: 1, by: "src" };
  }

  const loc = parseLoc(anchor.src);
  if (loc && anchor.component) {
    const near = list
      .map((c) => ({ c, l: parseLoc(c.src) }))
      .filter(({ c, l }) => l && l.file === loc.file && c.component === anchor.component);
    const m = best(
      near,
      ({ c, l }) => (sameText(anchor.text, c.text) ? 1e6 : 0) - Math.abs(l!.line - loc.line) * 10 + (anchor.cssPath && c.cssPath === anchor.cssPath ? 1 : 0),
    );
    if (m) {
      const dist = Math.abs(m.l!.line - loc.line);
      const confidence = Math.max(0.5, 0.9 - dist * 0.01) + (sameText(anchor.text, m.c.text) ? 0.05 : 0);
      return { match: m.c, confidence: round(confidence), by: "component" };
    }
  }

  if (anchor.text) {
    const m = best(
      list.filter((c) => sameText(anchor.text, c.text)),
      (c) => (anchor.component && c.component === anchor.component ? 2 : 0) + (c.cssPath === anchor.cssPath ? 1 : 0),
    );
    if (m) return { match: m, confidence: anchor.component && m.component === anchor.component ? 0.6 : 0.5, by: "text" };
  }

  return null;
}
