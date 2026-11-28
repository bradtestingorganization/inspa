/**
 * Names for handoffs (#193): the PR title, branch slug and commit message come from the
 * designer's prompt, minus the instruction to the tool ("give me 3 options").
 *
 * Pure, no imports: the UI imports it in the browser as `@inspa/core/naming`, so the
 * branch names it shows before the server answers are the ones the server makes.
 */

const COUNT = String.raw`(?:\d+|a\s+few|a\s+couple(?:\s+of)?|several|two|three|four|five|six|seven|eight|nine|ten)`;
const NOUN = String.raw`(?:options?|variants?|versions?|alternatives?|variations?|takes?|ideas?|choices?)`;
const VERB = String.raw`(?:give|show|make|create|generate|try|get|offer|suggest|propose|mock\s+up|sketch|do|send)`;
const LEAD = String.raw`(?:(?:and|then|also|but|so|just|please|pls|can\s+you|could\s+you|would\s+you|maybe)\s+)*`;
const TAIL = String.raw`(?:\s+(?:please|pls|to\s+(?:choose|pick)\s+from|for\s+me|for\s+us))*`;

const ADJ = String.raw`(?:(?:different|more|distinct|alternative|possible|other|new)\s+)?`;
const END = String.raw`(?=\s*(?:[,.;:!?)\-–—]|$))`;
/**
 * The ask for N options. Either addressed to the tool ("give me 3 options for …", "can you
 * show us two variants") or standing as its own clause ("…, 3 options", "… in 3 versions").
 * A count inside the design itself ("Add two options to the menu") is kept.
 */
const ASK_RE = new RegExp(
  String.raw`${LEAD}${VERB}\s+(?:me|us)\s+(?:(?:in|with|as)\s+)?${COUNT}\s+${ADJ}${NOUN}\b${TAIL}` +
    String.raw`|(?:(?<=(?:^|[,.;:!?(\-–—])\s*)|\b(?:and|then|in|with|as)\s+)${LEAD}(?:${VERB}\s+)?(?:(?:in|with|as)\s+)?${COUNT}\s+${ADJ}${NOUN}\b${TAIL}${END}`,
  "gi",
);
/** "give me some options", "show me options", "options please". */
const VAGUE_RE = new RegExp(String.raw`${LEAD}${VERB}\s+(?:me|us)\s+(?:some\s+|a\s+few\s+|more\s+)?${NOUN}\b${TAIL}`, "gi");

/**
 * The designer's prompt without the request for N options, as one tidy line:
 * `Make the table denser, give me 3 options` → `Make the table denser`.
 * Returns the first non-empty line unchanged (minus whitespace) if nothing would be left.
 */
export function stripOptionsRequest(prompt: string): string {
  const line = (prompt.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().replace(/\s+/g, " ");
  const cleaned = line
    .replace(/\(([^()]*)\)/g, (m, inner: string) => (cleanup(inner.replace(ASK_RE, "").replace(VAGUE_RE, "")) ? m : ""))
    .replace(ASK_RE, " ")
    .replace(VAGUE_RE, " ");
  // What's left after the ask was cut out: `for a bolder header` → `a bolder header`.
  const out = cleanup(cleaned).replace(/^(?:for|of|on|with|to)\s+/i, "");
  return out || line;
}

function cleanup(s: string): string {
  let out = s.replace(/\s+/g, " ").replace(/\s+([,.;:!?])/g, "$1");
  // Connectors and punctuation stranded at either end.
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out
      .trim()
      .replace(/^[,.;:!?\-–—]+\s*/, "")
      .replace(/\s*[,;:\-–—]+$/, "")
      .replace(/(?:^|\s)(?:and|then|also|but|so|please|pls|,)$/i, "")
      .replace(/^(?:and|then|also|but|so|please|pls)(?:\s|$)/i, "");
  }
  return out.replace(/[.!?]+$/, (m) => (m === "?" ? m : "")).trim();
}

/** Cut `text` to at most `max` chars at a word boundary, adding `…` if anything was cut. */
export function truncateWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, Math.max(1, max - 1));
  const space = room.lastIndexOf(" ");
  const cut = space >= Math.floor(max / 2) ? room.slice(0, space) : room;
  return `${cut.replace(/[\s,;:\-–—]+$/, "")}…`;
}

/** Most chars in a PR title / commit subject. */
export const MAX_TITLE = 72;

/**
 * PR title: the prompt without the options request, capitalized, at most 72 chars, plus
 * `(Inspa handoff, option B)` when `option` is given.
 */
export function handoffTitle(prompt: string, option?: string): string {
  const text = stripOptionsRequest(prompt);
  const suffix = option ? ` (Inspa handoff, option ${option.toUpperCase()})` : "";
  if (!text) return option ? `Inspa design handoff, option ${option.toUpperCase()}` : "Inspa design handoff";
  const head = text.charAt(0).toUpperCase() + text.slice(1);
  return truncateWords(head, MAX_TITLE - suffix.length) + suffix;
}

/** Commit subject for a variant's edit: `Make the table denser (Inspa option B)`. */
export function variantCommitMessage(prompt: string, letter: string): string {
  const suffix = ` (Inspa option ${letter.toUpperCase()})`;
  const text = stripOptionsRequest(prompt) || "Design change";
  return truncateWords(text.charAt(0).toUpperCase() + text.slice(1), MAX_TITLE - suffix.length) + suffix;
}

/** Most chars in a branch slug. */
export const MAX_SLUG = 40;

/**
 * Branch slug from a prompt: the options request dropped, lowercase `a-z0-9-`, at most 40
 * chars, never cut mid-word. Falls back to `variant`.
 */
export function slugify(text: string): string {
  const s = stripOptionsRequest(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (s.length <= MAX_SLUG) return s || "variant";
  const cut = s.slice(0, MAX_SLUG + 1);
  const dash = cut.lastIndexOf("-");
  // One very long word: cut it; otherwise end at the last whole word.
  return (dash > 0 ? cut.slice(0, dash) : s.slice(0, MAX_SLUG)).replace(/-+$/g, "") || "variant";
}
