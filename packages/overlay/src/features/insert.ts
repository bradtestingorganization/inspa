/**
 * Insert from the Library (#339): `inspa:insert-begin` puts the overlay in insert mode; the mark
 * under the pointer shows where the component would go (../insert.ts), a click posts
 * `inspa:insert-drop`, Esc (or `inspa:insert-cancel` from the UI) ends it.
 *
 * client.ts owns the event listeners: while `active` it hands pointer moves to `track`, a click to
 * `drop` and Esc to `end`, and calls `render` at the start of every overlay frame.
 */
import { ACCENT, OVERLAY_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { findStamped, labelPosition } from "../element.js";
import type { MessageHandlers } from "../features.js";
import { pointedTarget } from "../pointed.js";
import { canHoldChildren, dropTarget, flowsHorizontally, indicatorBox, insertWhere } from "../insert.js";
import { type InsertWhere, PROTOCOL_VERSION } from "../protocol.js";

export type Insert = ReturnType<typeof installInsert>;

export function installInsert({ win, doc, layer, post, schedule, setHovered, makeLabel }: OverlayContext) {
  // Insert from the Library (#339): where the component would go, under the pointer.
  let inserting: { label: string } | null = null;
  let insertAt: { el: Element; where: InsertWhere; horizontal: boolean } | null = null;
  const insertMark = doc.createElement("div");
  insertMark.setAttribute(OVERLAY_ATTRIBUTE, "insert");
  insertMark.style.cssText = `position:absolute;display:none;box-sizing:border-box;pointer-events:none;border-radius:2px;`;
  const insertLabel = makeLabel();
  insertLabel.setAttribute(OVERLAY_ATTRIBUTE, "insert-label");
  layer.append(insertMark, insertLabel);

  function drawInsert() {
    const at = inserting && insertAt && insertAt.el.isConnected ? insertAt : null;
    if (!at) {
      insertMark.style.display = "none";
      insertLabel.style.display = "none";
      return;
    }
    const r = at.el.getBoundingClientRect();
    const b = indicatorBox({ left: r.left, top: r.top, width: r.width, height: r.height }, at.where, at.horizontal);
    insertMark.setAttribute("data-where", at.where);
    insertMark.style.display = "block";
    insertMark.style.left = `${b.left}px`;
    insertMark.style.top = `${b.top}px`;
    insertMark.style.width = `${b.width}px`;
    insertMark.style.height = `${b.height}px`;
    insertMark.style.border = at.where === "inside" ? `2px dashed ${ACCENT}` : "0";
    insertMark.style.background = at.where === "inside" ? `${ACCENT}10` : ACCENT;
    const t = dropTarget(at.el);
    const name = t.usage && t.component ? `<${t.component}>` : `<${t.tag}>`;
    insertLabel.textContent = `Insert ${inserting!.label} ${at.where} ${name}`;
    insertLabel.style.display = "block";
    const size = insertLabel.getBoundingClientRect();
    const pos = labelPosition(
      { left: b.left, top: b.top },
      { width: size.width || 0, height: size.height || 18 },
      { width: win.innerWidth || Infinity, height: win.innerHeight || Infinity },
    );
    insertLabel.style.left = `${pos.left}px`;
    insertLabel.style.top = `${pos.top}px`;
  }

  function beginInsert(label: string) {
    inserting = { label: label.slice(0, 80) };
    insertAt = null;
    setHovered(null);
    schedule();
  }

  function endInsert(tellUi: boolean) {
    if (!inserting) return;
    inserting = null;
    insertAt = null;
    schedule();
    if (tellUi) post({ type: "inspa:insert-cancel", version: PROTOCOL_VERSION });
  }

  function trackInsert(e: MouseEvent) {
    const el = findStamped(pointedTarget(e)); // a quote mark is its <q>, as in hover (#1763)
    if (!el) {
      if (insertAt) {
        insertAt = null;
        schedule();
      }
      return;
    }
    const horizontal = flowsHorizontally(el);
    const r = el.getBoundingClientRect();
    const where = insertWhere({ left: r.left, top: r.top, width: r.width, height: r.height }, e.clientX, e.clientY, {
      horizontal,
      canInside: canHoldChildren(el),
    });
    if (insertAt?.el !== el || insertAt.where !== where || insertAt.horizontal !== horizontal) {
      insertAt = { el, where, horizontal };
      schedule();
    }
  }

  /** A click while inserting: drop the component where the mark is. */
  function drop(me: MouseEvent) {
    trackInsert(me);
    const at = insertAt;
    if (at) {
      endInsert(false);
      post({ type: "inspa:insert-drop", version: PROTOCOL_VERSION, target: dropTarget(at.el), where: at.where });
    }
  }

  const onMessage: MessageHandlers = {
    "inspa:insert-begin": (data) => beginInsert(typeof data.label === "string" ? data.label : "the component"),
    "inspa:insert-cancel": () => endInsert(false),
  };

  return {
    onMessage,
    /** True while insert mode is on. */
    get active(): boolean {
      return !!inserting;
    },
    track: trackInsert,
    drop,
    /** Leave insert mode; `tellUi` posts `inspa:insert-cancel`. */
    end: endInsert,
    render: drawInsert,
  };
}
