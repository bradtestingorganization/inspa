/**
 * MCP tool `edit_styles` (#143, PF-Integrations "Change styles through inspa so the edit is one undoable step"):
 * the agent sets CSS properties on one element through the running Inspa, which writes them into the element's own
 * stylesheet rule and records the write as one History step (one Undo). Its input schema comes from `@inspa/protocol`.
 *
 * How: Inspa's direct style write (`POST /api/style-edit`, core `editStyleRule`) needs `from` for each property,
 * what the browser computed for the element, so it can refuse when something other than the element's rule styles
 * it. The tool reads those values the way `get_styles` does (the screenshot browser on the running Inspa app's
 * page, from `.inspa/server.json`), then posts `{ src, changes: [{ prop, value, from }] }` with the server's token.
 * A refusal (`no-rule`, `mismatch`, `ambiguous`, …) comes back as the server's sentence and a hint to edit the
 * source instead; nothing is written then.
 *
 * Guardrails: a locked element (`.inspa/controls.json`) is refused with the edit runner's sentence before any
 * browser starts. No MCP SDK import; the browser is injectable, so unit tests never launch Chromium.
 */
import { elementLocation, lockedAmong, readAgentControls, sharedScreenshotBrowser } from "@inspa/core";
import { TOKEN_HEADER } from "../../guard.js";
import { readServerInfo } from "../../selection-api.js";
import { holdLocation, proveHeld } from "../../selection-proof.js";
import { protocolTool } from "../protocol-tool.js";
import { clip, quote, QUOTE_MAX } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";
import { routeOfSource } from "../route-of-source.js";
import { appPage } from "./screenshot.js";
import { lockedRefusal } from "../locks.js";
import { readComputedStyles, type StyleBrowser, type StylesToolDeps } from "./styles.js";
import { inspaHere } from "../../inspa-command.js";

export const NOT_RUNNING =
  "Inspa isn't running here, so nothing was changed: edit_styles writes through the running Inspa. Ask the designer to run " +
  `\`${inspaHere()}\`, or edit the source yourself and call record_step.`;

const FETCH_TIMEOUT_MS = 30_000;

const text = (t: string): McpToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): McpToolResult => ({ isError: true, content: [{ type: "text", text: t }] });

/** A CSS property name as the stylesheet writes it (`paddingTop` → `padding-top`), or null when it isn't one. */
export function cssPropertyName(raw: string): string | null {
  const name = raw.trim();
  if (!/^-{0,2}[a-zA-Z][\w-]*$/.test(name)) return null;
  return name.startsWith("--") ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

interface StyleEditAnswer {
  ok?: boolean;
  error?: string;
  reason?: string;
  agent?: boolean;
  files?: string[];
  message?: string;
  step?: number;
}

/** `edit_styles` with its browser (tests pass a stand-in). */
export function editStylesTool(deps: StylesToolDeps): McpTool {
  return protocolTool({
    name: "edit_styles",
    description:
      "Change an element's styles through Inspa, so the edit lands in the element's own CSS rule as one step the designer " +
      "can undo in History. `src` is its data-inspa-src (file:line:col, from get_selection); `styles` the CSS properties to set, e.g. " +
      '{"padding-top": "var(--space-3)", "color": "var(--color-accent)"}. Prefer token values (list_tokens). Needs Inspa running. ' +
      "Pass `url` when the element isn't on the app's first page: the page showing it (e.g. http://localhost:5173/invoices). " +
      "When Inspa can't write it directly (the rule isn't certain), it says why and changes nothing: edit the source then, and call record_step.",
    async run(args, ctx) {
      const src = elementLocation(ctx.root, args.src.trim());
      if (!src) return fail('`src` must be a data-inspa-src value, e.g. "src/App.tsx:12:5".');
      const locked = lockedAmong(readAgentControls(ctx.root), [src], ctx.root);
      if (locked) return fail(lockedRefusal(locked));

      // The protocol schema already caps the count at EDIT_STYLES_MAX, what one direct style write takes.
      const entries = Object.entries(args.styles);
      const changes: Array<{ prop: string; value: string }> = [];
      for (const [rawProp, rawValue] of entries) {
        const prop = cssPropertyName(rawProp);
        if (!prop) return fail(`Not a CSS property name: ${quote(rawProp)}`);
        const value = rawValue.trim();
        if (!value || /[\n;{}]/.test(value)) return fail(`\`styles.${clip(prop, QUOTE_MAX)}\` must be one CSS value, without ; { } or line breaks.`);
        if (changes.some((c) => c.prop === prop)) return fail(`${quote(prop)} is set twice.`);
        changes.push({ prop, value });
      }

      const info = readServerInfo(ctx.root);
      if (!info) return fail(NOT_RUNNING);
      const page = appPage(ctx.root, args.url ?? routeOfSource(ctx.root, src)) ?? NOT_RUNNING;
      if (typeof page === "string") return fail(page);

      const read = await readComputedStyles(
        deps,
        page,
        src,
        changes.map((c) => c.prop),
      );
      if ("error" in read) return read.error;
      // The page just drew the element at `src`, so its token is made from the file as it is now: a project without
      // Inspa's build plugin takes no location without one (#1422).
      const proof = proveHeld(holdLocation(ctx.root, src));
      const proven = "token" in proof && proof.token ? proof.token : src;
      const body = { src: proven, changes: changes.map((c) => ({ ...c, from: read.computed[c.prop] ?? "" })) };

      let res: Response;
      try {
        res = await fetch(new URL("/api/style-edit", info.url), {
          method: "POST",
          headers: { "content-type": "application/json", ...(info.token ? { [TOKEN_HEADER]: info.token } : {}) },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
      } catch {
        return fail(NOT_RUNNING); // not reachable: a stale server.json
      }
      const answer = ((await res.json().catch(() => ({}))) ?? {}) as StyleEditAnswer;
      if (res.ok && answer.ok) {
        const files = answer.files ?? [];
        return text(
          `${clip(answer.message ?? "Styles changed")}` +
            (files.length ? ` (${files.map((f) => clip(f, QUOTE_MAX)).join(", ")})` : "") +
            (typeof answer.step === "number" ? `. Step ${answer.step} in the designer's History; one Undo takes it back.` : "."),
        );
      }
      if (res.status === 403)
        return fail(`Inspa refused the request (403): restart \`${inspaHere()}\` so it writes a fresh .inspa/server.json, then try again.`);
      if (answer.reason === "busy")
        return fail("Inspa is running another edit right now, so nothing was changed. Wait for it to finish, then call edit_styles again.");
      const why = clip(answer.error ?? `status ${res.status}`);
      if (answer.agent) return fail(`Inspa didn't write it directly: ${why} Nothing was changed; edit the source instead, then call record_step.`);
      return fail(`Inspa couldn't change the styles (${res.status}): ${why}`);
    },
  });
}

export const tool: McpTool = editStylesTool({
  launch: () => sharedScreenshotBrowser().launch() as unknown as Promise<StyleBrowser>,
});
