/**
 * V3-08 CM-6, MO-CM-7: the / list grows out of the caret's x. A textarea has no API for where a character is drawn, so
 * this lays the text before `index` out in an invisible copy of the field (same font, padding, width and wrapping) and
 * reads where the next character would start. The result is in px from the textarea's border box, scroll taken off.
 */
const COPIED = [
  "boxSizing",
  "width",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "letterSpacing",
  "lineHeight",
  "textTransform",
  "textIndent",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
  "tabSize",
] as const;

export function caretOffset(field: HTMLTextAreaElement, index: number): { left: number; top: number } {
  const doc = field.ownerDocument;
  const css = doc.defaultView?.getComputedStyle(field);
  const copy = doc.createElement("div");
  if (css) for (const k of COPIED) copy.style[k] = css[k];
  copy.style.position = "absolute";
  copy.style.visibility = "hidden";
  copy.style.left = "-9999px";
  copy.style.top = "0";
  copy.style.borderStyle = "solid";
  copy.style.height = "auto";
  copy.style.overflow = "hidden";
  copy.textContent = field.value.slice(0, Math.max(0, Math.min(index, field.value.length)));
  const mark = doc.createElement("span");
  // A zero-width character so the mark has a box where the next character would go.
  mark.textContent = "​";
  copy.appendChild(mark);
  doc.body.appendChild(copy);
  const at = { left: mark.offsetLeft - field.scrollLeft, top: mark.offsetTop - field.scrollTop };
  copy.remove();
  return at;
}
