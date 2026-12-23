/** The first things to ask for in a new chat, from the app's own pages and said as a designer would. */
import type { Frame } from "../doc.js";

type Page = Pick<Frame, "id" | "name"> & Partial<Pick<Frame, "route" | "draft">>;
export interface FirstAsk {
  text: string;
  page: Pick<Frame, "id" | "name">;
}

/** Pages nobody starts with: errors, signing in, legal, test and example pages. */
const SKIP =
  /^\d+$|\b(?:error|errors|not ?found|404|500|unauthori[sz]ed|forbidden|maintenance|offline|log ?in|log ?out|sign ?in|sign ?up|sign ?out|register|forgot|reset|password|otp|verify|callback|onboarding|terms|privacy|legal|cookies?|test|tests|debug|demo|example|examples|playground|api)\b/i;
const MAIN = /^(?:dashboard|home|overview|index|start)$/i;
const FORM = /\b(?:new|create|add|edit|settings|profile|account|contact|checkout|compose|preferences)\b/i;
/** A plural noun is a list: Invoices, Customers, Tasks. */
const LIST = /(?:[^s]s|list|table|inbox|history|activity)$/i;

const name = (p: Page) => (MAIN.test(p.name) ? (/^dash|^over/i.test(p.name) ? `the ${p.name.toLowerCase()}` : "the home page") : p.name);

export function firstAsks(pages: readonly Page[]): FirstAsk[] {
  const fit = pages.filter(
    (p) =>
      !p.draft &&
      !p.id.startsWith("option-") &&
      p.name.trim() &&
      !SKIP.test(`${p.name} ${(p.route ?? "").replace(/[/_-]+/g, " ")}`) &&
      !/[:[\]*$/]/.test(p.name),
  );
  const out: FirstAsk[] = [];
  const take = (p: Page | undefined, say: (n: string) => string) => {
    if (p && !out.some((o) => o.page.id === p.id)) out.push({ text: say(name(p)), page: { id: p.id, name: p.name } });
  };
  const main = fit.find((p) => MAIN.test(p.name)) ?? fit[0];
  const list = fit.find((p) => p !== main && LIST.test(p.name) && !FORM.test(p.name));
  const form = fit.find((p) => p !== main && FORM.test(p.name));
  take(list, (n) => `Make ${n} easier to scan`);
  take(main, (n) => `Try three versions of ${n}`);
  take(form, (n) => `Make ${n} feel shorter and simpler`);
  const rest = fit.filter((p) => p !== main && p !== list && p !== form);
  if (out.length < 3) take(rest[0], (n) => `Make the main button on ${n} stand out`);
  if (out.length < 3) take(rest[1], (n) => `Give ${n} more room to breathe`);
  if (out.length === 1 && main) out.push({ text: `Make the most important thing on ${name(main)} stand out`, page: out[0]!.page });
  return out;
}
