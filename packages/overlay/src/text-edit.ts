/**
 * Inline text editing (#236) inside the overlay (./client.ts): double-click asks the UI whether the
 * selection's text is static (`inspa:text-request`); `inspa:text-begin` makes it editable in place,
 * and Enter, Esc or blur commits (`inspa:text-commit`; OV-9, master doc › E06: "Esc or a click outside keeps the
 * text; ⌘Z reverts"). `cancelText` (a mode switch, present mode) drops the edit, putting React's own text nodes back.
 */
import { SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "./constants.js";
import type { MessageHandlers } from "./features.js";
import { type OverlayToUiMessage, PROTOCOL_VERSION } from "./protocol.js";
import { domProps } from "./runtime-source/fibers.js";
import { sameStamp } from "./selection-key.js";

/** An element being edited in place. */
export interface TextEdit {
  el: HTMLElement;
  src: string;
  usage?: string;
  before: string;
  /** The element's child nodes (React's) and their text, to put back exactly. */
  nodes: ChildNode[];
  data: Array<string | null>;
  attr: string | null;
}

/** What inline text editing needs from the overlay. */
export interface TextEditHost {
  win: Window;
  doc: Document;
  post(msg: OverlayToUiMessage, targetOrigin?: string): void;
  /** Origin that said `inspa:hello`: page text only goes there. */
  parentOrigin(): string | null;
  selected(): Element | null;
  /** Find the selection again now: a hot update may just have replaced its element. */
  recheck(): void;
  /** Stress test (#428): a mode that changes the page's text is on, so editing must not start. */
  textLocked(): boolean;
  cancelDrag(): void;
  focusSelf(): void;
  schedule(): void;
}

export type TextEditing = ReturnType<typeof createTextEdit>;

export function createTextEdit(host: TextEditHost) {
  const { win, doc, post } = host;
  /** The element being edited in place, if any. */
  let editing: TextEdit | null = null;
  /** The src an `inspa:text-request` is waiting on (the UI answers with `inspa:text-begin`). */
  let textAsked: string | null = null;
  /** The last committed edit, until the UI says it failed (`inspa:text-revert`) or something else happens. */
  let committed: TextEdit | null = null;
  /** The last committed edit and its words, until it is undone or another begins. */
  let typed: { edit: TextEdit; text: string } | null = null;

  const collapse = (t: string | null | undefined) => (t ?? "").replace(/[\s\u00a0]+/g, " ").trim();

  /** Double-click on the selection: ask the UI whether its text is static in the source. */
  function requestText(el: Element) {
    const parentOrigin = host.parentOrigin();
    if (!parentOrigin || editing) return; // page text goes only to the hello origin
    const src = el.getAttribute(SRC_ATTRIBUTE) ?? "";
    if (!src) return;
    const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
    textAsked = src;
    const text = collapse(el.textContent);
    // #337: how many elements on the page render this same text from this same spot (a label map
    // used by every pill), so the UI can ask "This one only" vs "Everywhere (N)".
    let count = 0;
    for (const o of doc.querySelectorAll(`[${SRC_ATTRIBUTE}]`)) {
      if (sameStamp(o, src, usage) && collapse(o.textContent) === text) count++;
    }
    post({ type: "inspa:text-request", version: PROTOCOL_VERSION, src, ...(usage ? { usage } : {}), text, count: Math.max(1, count) }, parentOrigin);
  }

  /** `typed`: words already typed, before this element could take them or in one a hot update replaced. */
  function beginText(src: string, typed?: string) {
    if (editing || textAsked !== src) return;
    textAsked = null;
    if (!host.selected()?.isConnected) host.recheck();
    const el = host.selected() as HTMLElement | null;
    if (!el || !el.isConnected || el.getAttribute(SRC_ATTRIBUTE) !== src) {
      post({ type: "inspa:text-cancel", version: PROTOCOL_VERSION, src }, host.parentOrigin() ?? "*");
      return;
    }
    host.cancelDrag();
    committed = null;
    const nodes = Array.from(el.childNodes);
    const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
    editing = {
      el,
      src,
      ...(usage ? { usage } : {}),
      before: collapse(el.textContent),
      nodes,
      data: nodes.map((n) => (n.nodeType === 3 ? (n as Text).data : null)),
      attr: el.getAttribute("contenteditable"),
    };
    el.setAttribute("contenteditable", "plaintext-only");
    // Browsers without plaintext-only report something else; rich editing still works (we read textContent).
    if (el.contentEditable !== undefined && el.contentEditable !== "plaintext-only") el.setAttribute("contenteditable", "true");
    el.setAttribute("data-inspa-editing", "");
    el.addEventListener("focusout", onTextBlur);
    if (typed !== undefined) el.textContent = typed;
    host.focusSelf();
    try {
      el.focus({ preventScroll: true });
      const range = doc.createRange();
      range.selectNodeContents(el);
      if (typed !== undefined) range.collapse(false);
      const sel = win.getSelection?.();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch {
      /* jsdom / old browsers: still editable */
    }
    host.schedule();
  }

  /** Stop editing and put React's own text nodes back, with `text` shown in the first one (or the originals). */
  function finishText(t: TextEdit, text?: string) {
    t.el.removeEventListener("focusout", onTextBlur);
    if (t.attr === null) t.el.removeAttribute("contenteditable");
    else t.el.setAttribute("contenteditable", t.attr);
    t.el.removeAttribute("data-inspa-editing");
    const kids = Array.from(t.el.childNodes);
    if (kids.length !== t.nodes.length || kids.some((k, i) => k !== t.nodes[i])) t.el.replaceChildren(...t.nodes);
    t.nodes.forEach((n, i) => {
      const d = t.data[i];
      if (d !== null && d !== undefined) (n as Text).data = d;
    });
    if (text !== undefined) {
      const i = t.nodes.findIndex((n, k) => n.nodeType === 3 && collapse(t.data[k]) !== "");
      if (i >= 0) (t.nodes[i] as Text).data = text;
    }
    win.getSelection?.()?.removeAllRanges();
    host.schedule();
  }

  function commitText() {
    const t = editing;
    if (!t) return;
    editing = null;
    const text = collapse(t.el.textContent);
    const parentOrigin = host.parentOrigin();
    if (!text || text === t.before || !parentOrigin) {
      finishText(t);
      post({ type: "inspa:text-cancel", version: PROTOCOL_VERSION, src: t.src }, parentOrigin ?? "*");
      return;
    }
    finishText(t, text); // shown until hot reload brings the real change
    committed = t;
    typed = { edit: t, text };
    post(
      {
        type: "inspa:text-commit",
        version: PROTOCOL_VERSION,
        src: t.src,
        ...(t.usage ? { usage: t.usage } : {}),
        text,
        before: t.before,
      },
      parentOrigin,
    );
  }

  function cancelText() {
    const t = editing;
    if (!t) return;
    editing = null;
    finishText(t);
    post({ type: "inspa:text-cancel", version: PROTOCOL_VERSION, src: t.src }, host.parentOrigin() ?? "*");
  }

  /** A hot update replaced the element being typed in: go on in the new one, with what was typed. */
  function follow(el: Element) {
    const t = editing;
    if (!t || t.el === el) return;
    if (el.getAttribute(SRC_ATTRIBUTE) !== t.src) return commitText();
    const typed = t.el.textContent ?? "";
    editing = null;
    finishText(t);
    textAsked = t.src;
    beginText(t.src, collapse(typed) === t.before ? undefined : typed);
  }

  function revertText(src: string) {
    const t = committed;
    committed = null;
    if (t && t.src === src && t.el.isConnected) finishText(t);
  }

  /** The edit was undone. React puts the old words back only if it had rendered the new ones: if it had not, this does. */
  function undoText(src: string) {
    const t = typed;
    typed = null;
    if (!t || t.edit.src !== src || !t.edit.el.isConnected || collapse(t.edit.el.textContent) !== t.text) return;
    const children = (domProps(t.edit.el) as { children?: unknown } | undefined)?.children;
    const rendered = (Array.isArray(children) ? children : [children]).filter((c) => typeof c === "string" || typeof c === "number").join("");
    if (collapse(rendered) === t.edit.before) finishText(t.edit);
  }

  function onTextBlur() {
    // An element being taken off the page loses focus just before it goes: look once it has, `follow` goes on in its
    // replacement.
    const t = editing;
    queueMicrotask(() => {
      if (t && editing === t && t.el.isConnected) commitText();
    });
  }

  /** Type a space at the caret in `el` (undoable where execCommand works, a Range insert otherwise). */
  /** Type a space at the caret in `el` (undoable where execCommand works, a Range insert otherwise). */
  function insertSpace(el: HTMLElement) {
    try {
      if (typeof doc.execCommand === "function" && doc.execCommand("insertText", false, " ")) return;
    } catch {
      /* fall through */
    }
    const sel = win.getSelection?.();
    let range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !el.contains(range.commonAncestorContainer)) {
      range = doc.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    range.deleteContents();
    const sc = range.startContainer;
    if (sc.nodeType === 3) {
      (sc as Text).insertData(range.startOffset, " ");
      range.setStart(sc, range.startOffset + 1);
    } else {
      const t = doc.createTextNode(" ");
      range.insertNode(t);
      range.setStartAfter(t);
    }
    range.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  const onMessage: MessageHandlers = {
    // The element bar's Edit text: the same request a double-click on the selection makes.
    "inspa:text-ask": (data) => {
      const el = host.selected();
      if (typeof data.src === "string" && el && el.isConnected && el.getAttribute(SRC_ATTRIBUTE) === data.src) requestText(el);
    },
    "inspa:text-begin": (data) => {
      if (typeof data.src !== "string" || host.textLocked()) return;
      beginText(data.src, typeof data.typed === "string" ? data.typed : undefined);
      if (data.done === true) commitText();
    },
    "inspa:text-revert": (data) => {
      if (typeof data.src === "string") (data.undone === true ? undoText : revertText)(data.src);
    },
  };

  return {
    onMessage,
    /** The element being edited in place, if any. */
    get editing(): TextEdit | null {
      return editing;
    },
    requestText,
    beginText,
    commitText,
    cancelText,
    follow,
    revertText,
    insertSpace,
    /** The selection moved on: forget a pending request and the last commit. */
    forget() {
      textAsked = null;
      committed = null;
    },
  };
}
