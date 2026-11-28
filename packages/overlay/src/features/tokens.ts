/**
 * Tokens: `inspa:token-usage` (#356) outlines every element whose computed style resolves to a
 * token (../tokenUsage.ts), answers `inspa:token-usage-result`, and with `select: true` makes them
 * one multi-selection; `inspa:token-preview` (#423) previews a token's value on `:root`.
 *
 * client.ts calls `render` on every overlay frame.
 */
import { OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE, TOKEN_ACCENT } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { MAX_TOKEN_USAGE, PROTOCOL_VERSION, TOKEN_USAGE_PROPERTIES, type TokenUsageMessage } from "../protocol.js";
import { stampedElements } from "../selection-key.js";
import { matchTokenUsage, resolveTokenTargets } from "../tokenUsage.js";

export type Tokens = ReturnType<typeof installTokens>;

export function installTokens(ctx: OverlayContext) {
  const { win, doc, layer, post, schedule, selectAll } = ctx;
  // Tokens "Where used" (#356): every element using the token, outlined.
  let tokenUsed: Element[] = [];
  const tokenBoxes: HTMLDivElement[] = [];

  function renderTokenUsage() {
    const els = tokenUsed.filter((el) => el.isConnected);
    while (tokenBoxes.length < els.length) {
      const b = doc.createElement("div");
      b.setAttribute(OVERLAY_ATTRIBUTE, "token-usage");
      b.style.cssText = `position:absolute;display:none;box-sizing:border-box;pointer-events:none;border:1.5px solid ${TOKEN_ACCENT};border-radius:2px;background:${TOKEN_ACCENT}12;`;
      layer.appendChild(b);
      tokenBoxes.push(b);
    }
    tokenBoxes.forEach((b, i) => {
      const el = els[i];
      if (!el) {
        b.style.display = "none";
        return;
      }
      const r = el.getBoundingClientRect();
      b.style.display = "block";
      b.style.left = `${r.left}px`;
      b.style.top = `${r.top}px`;
      b.style.width = `${r.width}px`;
      b.style.height = `${r.height}px`;
    });
  }

  /** `inspa:token-preview` (#423): what `:root`'s inline style had for each previewed token. */
  const tokenPreviewed = new Map<string, { value: string; priority: string }>();
  function tokenPreview(name: unknown, value: unknown) {
    if (typeof name !== "string" || !/^--[A-Za-z0-9_-]{1,64}$/.test(name)) return;
    const style = doc.documentElement.style;
    if (typeof value === "string" && value.length <= 200 && !/[;{}]/.test(value)) {
      if (!tokenPreviewed.has(name)) tokenPreviewed.set(name, { value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) });
      style.setProperty(name, value);
    } else if (value === null) {
      const was = tokenPreviewed.get(name);
      if (!was) return;
      tokenPreviewed.delete(name);
      if (was.value) style.setProperty(name, was.value, was.priority);
      else style.removeProperty(name);
    } else return;
    // Where used outlines follow the new value.
    schedule();
  }

  /** `inspa:token-usage` (#356): outline (and with `select`, select) every element using a token. */
  function tokenUsage(msg: TokenUsageMessage) {
    if (typeof msg.name !== "string" || !msg.name) {
      tokenUsed = [];
      schedule();
      return;
    }
    const allowed = TOKEN_USAGE_PROPERTIES as readonly string[];
    const props = (Array.isArray(msg.properties) ? msg.properties : allowed).filter((p): p is string => typeof p === "string" && allowed.includes(p));
    const value = typeof msg.value === "string" ? msg.value : undefined;
    const targets = resolveTokenTargets(doc, win, msg.name, value, props, OVERLAY_ATTRIBUTE);
    const matches = matchTokenUsage(stampedElements(doc), (el) => win.getComputedStyle(el), targets);
    tokenUsed = matches.slice(0, MAX_TOKEN_USAGE).map((m) => m.el);
    const matched = new Set(matches.flatMap((m) => m.properties));
    post({
      type: "inspa:token-usage-result",
      version: PROTOCOL_VERSION,
      name: msg.name,
      count: matches.length,
      srcs: tokenUsed.map((el) => el.getAttribute(SRC_ATTRIBUTE) ?? ""),
      properties: props.filter((p) => matched.has(p)),
    });
    if (msg.select === true && tokenUsed.length && ctx.mode !== "comment") selectAll(tokenUsed);
    schedule();
  }

  const onMessage: MessageHandlers = {
    "inspa:token-usage": (data) => tokenUsage(data),
    "inspa:token-preview": (data) => tokenPreview(data.name, data.value),
  };

  return { onMessage, render: renderTokenUsage };
}
