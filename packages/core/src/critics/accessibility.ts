/**
 * Accessibility critic (#455, master doc › E15 › RN-11 Look, SY-8 Critic): what the step added that some people
 * can't use. Two sources, both limited to what the step changed so an old problem never sends a run back:
 *
 *  - the diff: buttons and links whose only content is tags (an icon) and that have no `aria-label`,
 *    `aria-labelledby` or `title`; images with no `alt` attribute; text/background pairs below WCAG AA in the rules and
 *    style objects the step touched (`checkContrastDiff`); inputs with no label anywhere in sight (advice: the label
 *    may be associated in a way source can't show).
 *  - the frames' DOM snapshot: elements the step changed that need a name and have none, and text below 4.5:1
 *    (3:1 for large text) against what is painted behind it.
 *
 * Anything source can't decide (a spread `{...props}`, an expression child `{label}`) is skipped, never guessed.
 */

import type { Critic, CriticDomNode, CriticFinding, CriticInput } from "@inspa/protocol";
import { checkContrast, contrastFindingText, formatRatio, WCAG } from "../guardrails/contrast.js";
import { checkContrastDiff } from "../guardrails/contrastDiff.js";
import { addedLineSets, childText, isDraftFile, jsxElements, MARKUP_FILE, matchFile, parseSrc, TEST_FILE, type JsxElement } from "./jsx-scan.js";

export const ACCESSIBILITY_CRITIC_ID = "accessibility";

/** Tags a person activates: they need an accessible name. `*IconButton` components are icon-only by design. */
const CONTROL_TAG = /^(button|a|\w*IconButton)$/;
const FIELD_TAG = /^(input|textarea|select)$/;
const CHECKED_TAG = (tag: string) => CONTROL_TAG.test(tag) || FIELD_TAG.test(tag) || tag === "img";

/** Roles that must have an accessible name (WAI-ARIA "name required"), for DOM nodes without `missingLabel`. */
const NAME_REQUIRED = new Set([
  "button",
  "link",
  "img",
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "switch",
  "slider",
  "searchbox",
  "spinbutton",
  "menuitem",
  "tab",
]);

function hasValue(v: string | true | undefined): boolean {
  return v === true ? false : typeof v === "string" && v.trim() !== "" && v.trim() !== '""';
}

function namedByAttrs(el: JsxElement): boolean {
  return ["aria-label", "aria-labelledby", "title"].some((a) => hasValue(el.attrs.get(a))) || (/IconButton$/.test(el.tag) && hasValue(el.attrs.get("label")));
}

function hidden(el: JsxElement): boolean {
  const role = el.attrs.get("role");
  const ariaHidden = el.attrs.get("aria-hidden");
  return ariaHidden === true || ariaHidden === "true" || ariaHidden === "{true}" || role === "presentation" || role === "none";
}

/** True when an unclosed `<label` comes before `offset` (the field is wrapped in its label). */
function insideLabel(text: string, offset: number): boolean {
  const head = text.slice(0, offset);
  return head.lastIndexOf("<label") > head.lastIndexOf("</label>");
}

function controlWord(tag: string): string {
  return tag === "a" ? "link" : "button";
}

function reviewSource(file: string, text: string, added: Set<number>): CriticFinding[] {
  const out: CriticFinding[] = [];
  const touched = (el: JsxElement) => {
    for (let l = el.line; l <= el.openEndLine; l++) if (added.has(l)) return true;
    return false;
  };
  for (const el of jsxElements(text, CHECKED_TAG)) {
    if (!touched(el) || el.spread || hidden(el)) continue;
    const at = { critic: ACCESSIBILITY_CRITIC_ID, file, line: el.line };
    if (el.tag === "img") {
      if (!el.attrs.has("alt"))
        out.push({ ...at, severity: "blocking", rule: "missing-alt", message: 'An image has no alt text: add alt (alt="" if it is decorative).' });
      continue;
    }
    if (FIELD_TAG.test(el.tag)) {
      if (el.attrs.get("type") === "hidden" || namedByAttrs(el) || el.attrs.has("id") || insideLabel(text, el.start)) continue;
      out.push({ ...at, severity: "advice", rule: "missing-label", message: `An <${el.tag}> has no label: wrap it in a <label>, or give it aria-label.` });
      continue;
    }
    if (namedByAttrs(el)) continue;
    if (el.selfClosing) {
      out.push({
        ...at,
        severity: "blocking",
        rule: "missing-name",
        message: `A ${controlWord(el.tag)} (<${el.tag}>) has no accessible name: give it aria-label.`,
      });
      continue;
    }
    if (el.children === undefined) continue;
    const kids = childText(el.children);
    if (kids.unknown || kids.named || kids.text) continue;
    out.push({
      ...at,
      severity: "blocking",
      rule: "missing-name",
      message: `A ${controlWord(el.tag)} (<${el.tag}>) has only an icon and no accessible name: give it aria-label.`,
    });
  }
  return out;
}

function nodeMessage(node: CriticDomNode): string {
  const role = node.role ?? node.tag;
  return role === "img" ? `An image (${node.selector}) has no alt text.` : `A ${role} (${node.selector}) has no accessible name.`;
}

function reviewDom(input: CriticInput, added: Map<string, Set<number>>): CriticFinding[] {
  const out: CriticFinding[] = [];
  for (const frame of input.frames) {
    for (const node of frame.dom ?? []) {
      const src = parseSrc(node.src);
      const file = src ? matchFile(added.keys(), src.file) : undefined;
      const changed = node.changed === true || (file !== undefined && added.get(file)!.has(src!.line));
      if (!changed) continue;
      const at = { critic: ACCESSIBILITY_CRITIC_ID, selector: node.selector, ...(src ? { file: file ?? src.file, line: src.line } : {}) };
      const role = node.role ?? "";
      const missing = node.missingLabel ?? (NAME_REQUIRED.has(role) && !node.name?.trim());
      if (missing) out.push({ ...at, severity: "blocking", rule: role === "img" ? "missing-alt" : "missing-name", message: nodeMessage(node) });
      const c = node.contrast;
      if (c && !c.backgroundImage && node.text?.trim()) {
        const r = checkContrast({
          color: c.color,
          backgrounds: c.backgrounds,
          ...(c.fontSize ? { fontSize: c.fontSize } : {}),
          ...(c.fontWeight ? { fontWeight: c.fontWeight } : {}),
        });
        if (r && !r.aa) {
          const need = r.large ? WCAG.aa.large : WCAG.aa.normal;
          out.push({
            ...at,
            severity: "blocking",
            rule: "contrast",
            message: `Text contrast is ${formatRatio(r.ratio)} on ${node.selector} (${r.foreground} on ${r.background}), needs ${formatRatio(need)}${r.large ? " (large text)" : ""}.`,
          });
        }
      }
    }
  }
  return out;
}

export function reviewAccessibility(input: CriticInput): CriticFinding[] {
  const { before, after } = input.diff;
  const added = addedLineSets(input.diff);
  const out: CriticFinding[] = [];
  for (const [file, lines] of added) {
    if (!MARKUP_FILE.test(file) || TEST_FILE.test(file)) continue;
    const text = after[file] ?? Object.entries(after).find(([k]) => k.replace(/\\/g, "/") === file)?.[1] ?? "";
    out.push(...reviewSource(file, text, lines));
  }
  const tokens = input.project?.tokens;
  for (const f of checkContrastDiff({ before, after, ...(tokens?.length ? { tokens } : {}) })) {
    out.push({
      critic: ACCESSIBILITY_CRITIC_ID,
      severity: "blocking",
      rule: "contrast",
      file: f.file,
      line: f.line,
      message: `Contrast too low: ${contrastFindingText(f)}.`,
    });
  }
  // The same problem seen in source and in the frame is one finding: keep the source one, with the frame's selector.
  const seen = new Map<string, CriticFinding>();
  for (const f of out) seen.set(`${f.rule}|${f.file}|${f.line}`, f);
  for (const f of reviewDom(input, added)) {
    const twin = f.file !== undefined ? seen.get(`${f.rule}|${f.file}|${f.line}`) : undefined;
    if (twin) {
      if (!twin.selector && f.selector) twin.selector = f.selector;
      continue;
    }
    out.push(f);
  }
  // Drafts are explorations: what they lack is advice until promoted.
  return out.map((f) => (f.file && isDraftFile(f.file) ? { ...f, severity: "advice" } : f));
}

export const accessibilityCritic: Critic = {
  id: ACCESSIBILITY_CRITIC_ID,
  title: "Accessibility",
  review: reviewAccessibility,
};
