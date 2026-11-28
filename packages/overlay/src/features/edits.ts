/**
 * Variant compare (#272): `inspa:mark-edits` lists the lines an option changed; the overlay
 * outlines every edited element (../edits.ts) with a numbered badge and answers `inspa:edits`
 * to the asking origin, again whenever the set changes. `inspa:edit-details` gives each badge's
 * hover text.
 *
 * client.ts calls `render` on every overlay frame and `schedule` after DOM changes.
 */
import { COMPONENT_ATTRIBUTE, EDITS_SETTLE_MS, EDIT_ACCENT, EDIT_OUTSIDE_ACCENT, OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { type EditedMatch, findEdited } from "../edits.js";
import { labelPosition, labelText, readStyles } from "../element.js";
import type { MessageHandlers } from "../features.js";
import { type EditMark, type EditedElement, PROTOCOL_VERSION } from "../protocol.js";

export type Edits = ReturnType<typeof installEdits>;

export function installEdits({ win, doc, layer, post, schedule }: OverlayContext) {
  // Edit marks (#272): what an option changed, outlined with a numbered badge each.
  let editMarks: EditMark[] = [];
  let editRequest = "";
  let editOrigin: string | null = null;
  let edited: EditedMatch[] = [];
  let editsSig = "";
  /** `scroll: true` on the last mark-edits (#168): scroll the first edit into view once it is found. */
  let editScroll = false;
  let editsTimer: ReturnType<typeof setTimeout> | undefined;
  const editDetails = new Map<string, string[]>();
  const editBoxes: Array<{ box: HTMLDivElement; badge: HTMLDivElement }> = [];
  const editTip = doc.createElement("div");
  editTip.setAttribute(OVERLAY_ATTRIBUTE, "edit-tip");
  editTip.setAttribute("role", "tooltip");
  editTip.style.cssText =
    "position:absolute;display:none;pointer-events:none;background:#1a1d24;color:#fff;font:500 11px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:6px 8px;border-radius:6px;white-space:pre;max-width:min(480px,90vw);overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,.25);";
  let editTipKey: string | null = null;

  /** Outline every edited element; the first instance of each stamp carries the numbered badge (#272). */
  function renderEdits() {
    while (editBoxes.length < edited.length) {
      const box = doc.createElement("div");
      box.setAttribute(OVERLAY_ATTRIBUTE, "edit");
      const badge = doc.createElement("div");
      badge.setAttribute(OVERLAY_ATTRIBUTE, "edit-badge");
      badge.addEventListener("mouseenter", () => showEditTip(badge.getAttribute("data-edit-key"), badge));
      badge.addEventListener("mouseleave", () => showEditTip(null, badge));
      layer.insertBefore(box, editTip.parentNode === layer ? editTip : null);
      layer.insertBefore(badge, editTip.parentNode === layer ? editTip : null);
      editBoxes.push({ box, badge });
    }
    if (editTip.parentNode !== layer) layer.append(editTip);
    const numbers = new Map<string, number>();
    const badged = new Set<string>();
    editBoxes.forEach(({ box, badge }, i) => {
      const m = edited[i];
      const r = m && m.el.isConnected ? m.el.getBoundingClientRect() : null;
      if (!m || !r) {
        box.style.display = "none";
        badge.style.display = "none";
        return;
      }
      if (!numbers.has(m.key)) numbers.set(m.key, numbers.size + 1);
      const n = numbers.get(m.key)!;
      const color = m.outside ? EDIT_OUTSIDE_ACCENT : EDIT_ACCENT;
      box.setAttribute("data-edit-key", m.key);
      box.setAttribute("data-outside", String(m.outside));
      box.style.cssText = `position:absolute;display:block;box-sizing:border-box;pointer-events:none;border:2px dashed ${color};border-radius:3px;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;`;
      if (badged.has(m.key)) {
        badge.style.display = "none";
        return;
      }
      badged.add(m.key);
      badge.setAttribute("data-edit-key", m.key);
      badge.setAttribute("data-outside", String(m.outside));
      badge.textContent = m.outside ? `⚠ ${n}` : String(n);
      const lines = editDetails.get(m.key) ?? [editLabel(m)];
      badge.title = lines.join("\n");
      const w = win.innerWidth || doc.documentElement?.clientWidth || Infinity;
      const left = Math.max(0, Math.min(r.right - 10, w - 28));
      const top = Math.max(0, r.top - 10);
      badge.style.cssText = `position:absolute;display:block;pointer-events:auto;cursor:help;min-width:18px;height:18px;box-sizing:border-box;padding:0 5px;border-radius:9px;background:${color};color:#fff;font:600 11px/18px ui-sans-serif,system-ui,sans-serif;text-align:center;left:${left}px;top:${top}px;box-shadow:0 0 0 2px #fff;`;
    });
    if (editTipKey && editTip.style.display === "block") showEditTip(editTipKey, editBoxes.find((b) => b.badge.getAttribute("data-edit-key") === editTipKey && b.badge.style.display === "block")?.badge ?? null);
  }

  function editLabel(m: EditedMatch): string {
    return labelText(m.el.getAttribute(SRC_ATTRIBUTE) ?? "", m.el.getAttribute(COMPONENT_ATTRIBUTE) ?? "");
  }

  /** The hover card of a badge: the element's label and its before → after properties (#272). */
  function showEditTip(k: string | null, badge: HTMLElement | null) {
    editTipKey = k;
    if (!k || !badge || badge.style.display === "none") {
      editTip.style.display = "none";
      return;
    }
    const m = edited.find((x) => x.key === k);
    const lines = editDetails.get(k) ?? (m ? [editLabel(m)] : []);
    editTip.textContent = lines.join("\n");
    editTip.setAttribute("data-edit-key", k);
    editTip.style.display = "block";
    const b = badge.getBoundingClientRect();
    const size = editTip.getBoundingClientRect();
    const pos = labelPosition(
      { left: b.left, top: b.bottom + 4 + (size.height || 16) + 1 },
      { width: size.width || 0, height: size.height || 16 },
      { width: win.innerWidth || Infinity, height: win.innerHeight || Infinity },
    );
    editTip.style.left = `${pos.left}px`;
    editTip.style.top = `${pos.top}px`;
  }

  /** Re-find the edited elements; tell the UI when the set changed. */
  function refreshEdits() {
    if (editsTimer !== undefined) clearTimeout(editsTimer);
    editsTimer = undefined;
    edited = findEdited(doc, editMarks);
    if (editScroll && edited.length) {
      editScroll = false;
      try {
        edited[0]!.el.scrollIntoView({ block: "center", inline: "nearest" });
      } catch {
        // No layout (e.g. a test DOM): the outline still shows.
      }
    }
    const firsts = new Map<string, EditedMatch & { count: number }>();
    for (const m of edited) {
      const f = firsts.get(m.key);
      if (f) f.count++;
      else firsts.set(m.key, { ...m, count: 1 });
    }
    const sig = [...firsts.values()].map((m) => `${m.key}:${m.count}:${m.outside}`).join(",");
    if (sig !== editsSig || !editMarks.length) {
      editsSig = sig;
      if (editOrigin && editRequest) {
        let n = 0;
        const edits: EditedElement[] = [...firsts.values()].map((m) => {
          const usage = m.el.getAttribute(USAGE_ATTRIBUTE);
          const styles = readStyles(m.el);
          return {
            key: m.key,
            n: ++n,
            src: m.el.getAttribute(SRC_ATTRIBUTE) ?? "",
            ...(usage ? { usage } : {}),
            component: m.el.getAttribute(COMPONENT_ATTRIBUTE) ?? "",
            tag: m.el.tagName.toLowerCase(),
            outside: m.outside,
            count: m.count,
            ...(styles ? { styles } : {}),
          };
        });
        post({ type: "inspa:edits", version: PROTOCOL_VERSION, requestId: editRequest, edits }, editOrigin);
      }
    }
    if (!editMarks.length) showEditTip(null, null);
    schedule();
  }

  function scheduleEdits() {
    if (!editMarks.length) return;
    if (editsTimer !== undefined) clearTimeout(editsTimer);
    editsTimer = setTimeout(refreshEdits, EDITS_SETTLE_MS);
  }

  const onMessage: MessageHandlers = {
    "inspa:mark-edits": (data, e) => {
      // Edited elements' styles go to a real origin only, like inspect answers.
      if (typeof e.origin !== "string" || !/^https?:\/\/[^/]+$/.test(e.origin)) return;
      editOrigin = e.origin;
      editRequest = String(data.requestId ?? "");
      editMarks = Array.isArray(data.marks) ? data.marks.filter((m) => m && typeof m.file === "string" && Array.isArray(m.lines)) : [];
      editScroll = data.scroll === true;
      editsSig = "\u0000"; // always answer a fresh request
      refreshEdits();
    },
    "inspa:edit-details": (data) => {
      editDetails.clear();
      if (Array.isArray(data.details)) {
        for (const d of data.details) {
          if (d && typeof d.key === "string" && Array.isArray(d.lines)) editDetails.set(d.key, d.lines.map(String));
        }
      }
      schedule();
    },
  };

  return {
    onMessage,
    render: renderEdits,
    /** The DOM changed: re-find the edited elements once things settle. */
    schedule: scheduleEdits,
    /** The elements `inspa:mark-edits` outlined, in document order. */
    get elements(): Element[] {
      return edited.map((m) => m.el);
    },
    dispose() {
      if (editsTimer !== undefined) clearTimeout(editsTimer);
    },
  };
}
