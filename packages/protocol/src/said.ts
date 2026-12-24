/**
 * A message as the person wrote it. What is sent to the agent, and kept with the chat and the History step, is their
 * words with notes of Inspa's own after them (the page, drawings, how to go about it), or an instruction Inspa wrote for
 * something they did by hand. Chat, chat titles and History show only {@link saidWords}.
 */

/** The heading of notes that have none of their own ({@link withNotes}). */
export const NOTES_HEAD = "Notes from Inspa:";

const NOTES =
  /\n\n(?:Notes from Inspa:|Screen: |Selected: |Context: |Element: |Component: |Drawn on the canvas, selected:|From Figma: |While this waited, the element |Only change how it looks\. |Only change this place\. |Edited by hand\. |Its own file; leave the other pages|Make one new reusable component for this project's library|(?:Rules for this file|Rules|Its steps now): ?|[^\n]{1,200} crashed: )/;

/** `words` with notes for the agent after them, always told apart from the words. */
export function withNotes(words: string, notes: string | undefined): string {
  if (!notes) return words;
  return NOTES.test(`\n\n${notes}`.slice(0, 260)) && `\n\n${notes}`.search(NOTES) === 0 ? `${words}\n\n${notes}` : `${words}\n\n${NOTES_HEAD}\n${notes}`;
}

const andList = (items: string[]) => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
/** A component by its name; a plain element has none a designer would know. */
const named = (tag: string | undefined) => (tag && /^[A-Z]/.test(tag) ? tag : null);

/** A change made by hand that the agent carries out: which looks, on what. */
function changedByHand(prompt: string): string | null {
  if (!/(^|\n\n)Apply these visual changes made on /.test(prompt)) return null;
  const on = [...new Set([...prompt.matchAll(/^<([^>]+)> at /gm)].map((m) => named(m[1]) ?? "this element"))];
  const looks = [...prompt.matchAll(/^- (?::[\w-]+ )?([a-z][\w-]*): /gm)].map((m) => m[1]!.replace(/-/g, " ")).filter((l) => l !== "rule");
  const what = [...new Set(looks)];
  const where = on.length > 1 ? `${on.length} elements` : (on[0] ?? "this element");
  return what.length && what.length < 4 ? `Change the ${andList(what)} of ${where}` : `Change how ${where} looks`;
}

/** Instructions Inspa wrote, as what the person asked for. */
const WRITTEN: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => string]> = [
  [/^Give <([^>]+)> [\s\S]*Write it in the styling this element already uses/, (m) => `Change how ${named(m[1]) ?? "this element"} moves`],
  [/^Add a new variant to the <([^>]+)> component: [^=\n]+="([^"\n]*)"/, (m) => `Add a “${m[2]}” kind of ${m[1]}`],
  [/^Fix this error from "[\s\S]*": /, () => "Fix what went wrong"],
  [/^Fix what went wrong in "/, () => "Fix what went wrong"],
  [/^Create a new screen \(a prototype page\) in \S+, replacing its placeholder content: ([\s\S]*)/, (m) => m[1]!],
  [/^Change the prototype "(?:[^"\\]|\\.)*" in \S+: ([\s\S]*)/, (m) => m[1]!],
  [/^(Add a .+ page at \S+), and show it at that route where this app switches its pages/, (m) => m[1]!],
  [/^Change the (\S+) component \([^)\n]+\) everywhere it's used:\s*([\s\S]*)/, (m) => `Change ${m[1]} everywhere it's used: ${m[2]}`],
  [/^Use the "[^"\n]+" skill: ([\s\S]*)/, (m) => m[1]!],
  [/^(Add [^\n]+ to my app), from the prototype in inspa\/drafts\//, (m) => m[1]!],
  [/^New screen: ([\s\S]*)/, (m) => m[1]!],
  [/^Take [A-Z] of [\w-]+: ([\s\S]*)/, (m) => m[1]!],
];

/** A hand edit the agent makes, as Your edits lists it: "Button, all uses · Weight · 500 → 700". */
function handEdit(prompt: string): string | null {
  if (!prompt.includes("\n\nEdited by hand. ")) return null;
  // Other notes can come before that one.
  const m = /^(.+?) · (.+?)(?: · (.*) → (.*))?$/s.exec(prompt.slice(0, prompt.search(NOTES)).trim());
  return m ? `${m[1]}: ${m[2]!.toLowerCase()}${m[4] ? ` ${m[3]} to ${m[4]}` : ""}` : null;
}

export function saidWords(prompt: string): string {
  const byHand = handEdit(prompt) ?? changedByHand(prompt);
  if (byHand) return byHand;
  const at = prompt.search(NOTES);
  let words = (at < 0 ? prompt : prompt.slice(0, at)).trim();
  for (const [re, say] of WRITTEN) {
    const m = re.exec(words);
    if (m) words = say(m).trim();
  }
  return words;
}

/** The page a message was about, by its name on the canvas, and the element picked on it, when the notes say. */
export function saidAbout(prompt: string): { page?: string; element?: string } {
  const page = /\n\n(?:[\s\S]*\n)?Screen: (.+?) \(\/[^\n]*\)(?:\n|$)/.exec(prompt)?.[1];
  const element = /\nElement: (\S+) \(/.exec(prompt)?.[1];
  return { ...(page ? { page } : {}), ...(named(element) ? { element: element! } : {}) };
}
